# UML Activity Diagram: `POST /api/v1/matches/submit`

Наскрізна діаграма діяльності (UML Activity Diagram) із доріжками відповідальності (Swim Lanes) для процесу фіксації результатів матчу, розрахунку рейтингу RR, обробки всіх виняткових випадків (помилок валідації, авторизації, мережевих збоїв, станів ростеру) та компенсуючої транзакції (Saga) у разі збою бази даних.

## Візуалізація діаграми

![UML Activity Diagram — POST /api/v1/matches/submit](./01-matches-submit.png)

## Учасники (Swim Lanes)

| Доріжка | Роль у потоці |
|---------|---------------|
| **Frontend SPA (Client)** | Слідує HATEOAS-посиланню `_links.submit_match`, надсилає `POST /api/v1/matches/submit` з `Authorization: Bearer <token>`, оновлює UI або відображає помилку |
| **match-analytics-service** | Оркестратор процесу: перевіряє Bearer-токен, валідує статус ростеру, викликає розрахунок рейтингу, архівує ростер, зберігає матч і виконує компенсацію при збої БД |
| **roster-service** | Власник агрегату `Roster`: валідує JWT через `JwtAuthenticationFilter`, повертає поточний стан ростеру, переводить ростер у `ARCHIVED` або відкатує у `DRAFT` (`unarchive`) |
| **rank-calculator-service** | Stateless-сервіс розрахунку `deltaRR` та `tierStatus` за статистикою матчу (`POST /internal/v1/calculate-rating`) із валідацією статистики (`deaths <= 24`) |
| **analytics_db** | PostgreSQL БД сервісу аналітики: транзакційний запис у таблиці `matches` та `match_players` |

## Код діаграми (PlantUML)

```plantuml
@startuml 01-matches-submit
title UML Activity Diagram — POST /api/v1/matches/submit (Exceptions & Saga Compensation)

skinparam conditionStyle diamond
skinparam activity {
  BackgroundColor #F8FAFC
  BorderColor #334155
  ArrowColor #1E293B
  DiamondBackgroundColor #FEF3C7
  DiamondBorderColor #B45309
}
skinparam swimlane {
  BorderColor #64748B
  TitleBackgroundColor #E2E8F0
  TitleFontStyle bold
}

|Frontend SPA (Client)|
start
:Отримати _links.submit_match\nта зібрати форму статистики матчу;
:POST /api/v1/matches/submit\n(Authorization: Bearer <JWT>, JSON body);

|match-analytics-service|
:Перевірити заголовок Authorization;
if () then ([Bearer-токен відсутній\nабо порожній])
  :Повернути 401 Unauthorized\n("Missing or invalid Bearer token");
  |Frontend SPA (Client)|
  :Відобразити помилку авторизації (401);
  stop
else ([Bearer-токен присутній])
  |match-analytics-service|
  :REST: GET /api/v1/rosters/{rosterId}\n(Authorization: Bearer <JWT>, @Retryable x3);
endif

|roster-service|
:JwtAuthenticationFilter:\nвалідація JWT-токена;
if () then ([401 / 403 — невалідний токен\nабо немає прав])
  :Повернути 401 / 403\n(ErrorDto: INVALID_TOKEN / FORBIDDEN);
  |match-analytics-service|
  :Перехопити HttpClientResponseException\nта повернути 401/403 (або 400);
  |Frontend SPA (Client)|
  :Відобразити помилку доступу (401/403);
  stop
else ([токен валідний])
  |roster-service|
  if () then ([ростер не знайдено — 404])
    :Повернути 404 Not Found\n(ErrorDto: ROSTER_NOT_FOUND);
    |match-analytics-service|
    :Повернути 400 Bad Request\n("Roster not found");
    |Frontend SPA (Client)|
    :Відобразити помилку (400 Bad Request);
    stop
  else ([ростер знайдено — 200 OK])
    |roster-service|
    :Повернути стан ростеру (status);
  endif
endif

|match-analytics-service|
if () then ([збій мережі / таймаут\nroster-service])
  :Повернути 400 Bad Request\n("Could not verify roster status");
  |Frontend SPA (Client)|
  :Відобразити помилку зв'язку (400);
  stop
elseif () then ([status == ARCHIVED])
  |match-analytics-service|
  :Повернути 409 Conflict\n("Match already submitted for roster");
  |Frontend SPA (Client)|
  :Відобразити "Match Already Submitted" (409);
  stop
elseif () then ([status == DRAFT\nабо інший != LOCKED])
  |match-analytics-service|
  :Повернути 400 Bad Request\n("Roster must be LOCKED before submission");
  |Frontend SPA (Client)|
  :Відобразити помилку стану ростеру (400);
  stop
else ([status == LOCKED — продовження])
  |match-analytics-service|
  :Згенерувати matchId (UUID);
  :REST: POST /internal/v1/calculate-rating\n(статистика матчу, @Retryable x3);
endif

|rank-calculator-service|
:Валідація статистики матчу\n(roundMargin 1..13, deaths <= 24, ACS 0..1000);
if () then ([невалідні дані — 400\nIMPOSSIBLE_MATCH_STATS])
  :Повернути 400 Bad Request;
  |match-analytics-service|
  :Перервати процес (ростер НЕ архівується),\nповернути помилку клієнту;
  |Frontend SPA (Client)|
  :Відобразити помилку валідації статистики;
  stop
else ([статистика валідна])
  |rank-calculator-service|
  :Розрахувати deltaRR та tierStatus\nза RatingPolicy та повернути 200 OK;
endif

|match-analytics-service|
if () then ([збій мережі / таймаут\nrank-calculator-service])
  :Перервати процес (ростер НЕ архівується),\nповернути помилку розрахунку (500/400);
  |Frontend SPA (Client)|
  :Відобразити помилку сервісу рейтингу;
  stop
else ([отримано deltaRR, tierStatus])
  |match-analytics-service|
  :REST: POST /api/v1/rosters/{rosterId}/archive\n(Authorization: Bearer <JWT>);
endif

|roster-service|
:Перевірити JWT та перевести\nростер у стан ARCHIVED;
if () then ([вже ARCHIVED — race condition 409])
  :Повернути 409 Conflict\n(ErrorDto: ROSTER_ALREADY_ARCHIVED);
  |match-analytics-service|
  :Повернути 409 Conflict\n("Match already submitted");
  |Frontend SPA (Client)|
  :Відобразити "Match Already Submitted" (409);
  stop
elseif () then ([інша помилка архівації /\nтаймаут / 401 / 403])
  |match-analytics-service|
  :Повернути 400 Bad Request\n("Failed to archive roster");
  |Frontend SPA (Client)|
  :Відобразити помилку архівації (400);
  stop
else ([204 No Content])
  |roster-service|
  :Зберегти статус ARCHIVED у roster_db\nта повернути 204 No Content;
endif

|match-analytics-service|
:Розпочати DB-транзакцію (JDBI useTransaction);

|analytics_db|
:INSERT INTO matches (...)\nINSERT INTO match_players (...);
if () then ([збій БД / SQL Exception /\nвтрата з'єднання])
  :Rollback\n(analytics_db);
  |match-analytics-service|
  :Компенсуюча дія (Saga Rollback):\nREST: POST /api/v1/rosters/{rosterId}/unarchive\n(Authorization: Bearer <JWT>);
  |roster-service|
  if () then ([компенсація успішна — 204])
    :Перевести ростер назад\nз ARCHIVED у DRAFT (204 No Content);
  else ([збій компенсації])
    |match-analytics-service|
    :Залогувати критичний збій компенсації\n(log.warn — потрібне ручне втручання);
  endif
  |match-analytics-service|
  :Повернути 500 Internal Server Error\n("Failed to persist match");
  |Frontend SPA (Client)|
  :Відобразити помилку сервера (500);
  stop
else ([COMMIT успішний])
  |analytics_db|
  :COMMIT\n(analytics_db);
endif

|match-analytics-service|
:Повернути 200 OK\n(MatchSubmissionResponse: matchId, deltaRR, tierStatus);

|Frontend SPA (Client)|
:Відобразити картку результату (deltaRR, tierStatus);
:Re-GET: GET /api/v1/rosters/{rosterId}\nдля оновлення стану ARCHIVED та _links;
stop
@enduml
```
