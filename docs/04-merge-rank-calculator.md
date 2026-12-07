# ADR 004 — Злиття `rank-calculator-service` із `match-analytics-service`

**Статус:** Proposed  
**Дата:** 2026-12-07  
**Автор:** Колачко Н. І. (група КС-23)  
**Область:** архітектура мікросервісів, межі сервісів, продуктивність у Cloud Run (`match-analytics-service`, `rank-calculator-service`)

---

## Контекст (Context)

У поточній архітектурі **Valorant Tactical Hub (VTH)** розгорнуто три окремі Micronaut-мікросервіси в Google Cloud Run (`europe-west3`, `min-instances=0`, `max-instances=3`, `--cpu-boost`) та дві бази даних у Neon PostgreSQL (`eu-central-1`):

- `roster-service` (БД `roster_db`) — керування складами команд, ролями капітана, JWT-аутентифікацією та HATEOAS-контрактами.
- `match-analytics-service` (БД `analytics_db`) — прийом результатів матчу (`POST /api/v1/matches/submit`), оркестрація перевірки/архівації ростеру, збереження історії матчів.
- `rank-calculator-service` (stateless, без БД) — єдиний внутрішній ендпоінт `POST /internal/v1/calculate-rating`, який обчислює `deltaRR` та `tierStatus` за детермінованою формулою (`RatingPolicy`).

Під час реального розгортання та тестування в Google Cloud Run (`min-instances=0`) виявилося вузьке місце:
1. **`rank-calculator-service` викликається виключно з `match-analytics-service`** у синхронному ланцюжку `POST /api/v1/matches/submit` — жоден інший сервіс або клієнт напряму до нього не звертається.
2. **Каскадний холодний старт (Cascading Cold Start):** при першому запиті після простою `match-analytics-service` має дочекатися пробудження власного контейнера (~4–6 с), потім `roster-service` (~4–6 с), а потім ще й `rank-calculator-service` (~3–5 с). Через це в `match-analytics-service` довелося додавати `@Retryable(attempts = "3", delay = "1s", multiplier = "2.0")` на `RankCalculatorClient` та збільшувати `read-timeout: 25s` у `application-cloud.yml`.
3. **Надмірний мережевий та інфраструктурний оверхед:** проста CPU-легка формула (~20–40 рядків чистої Java-логіки без БД та зовнішніх залежностей) упакована в окремий JVM-контейнер (`512Mi` RAM), окремий Docker-образ у Artifact Registry (`cnu-repo`) та окремий Cloud Run сервіс.

---

## Архітектурний аналіз за чотирма критеріями

### 1. DDD Bounded Contexts та темп змін (Volatility)
- **Єдина мова (Ubiquitous Language):** Обидва компоненти оперують спільними поняттями одного контексту *Match Analytics & Competitive Rating* (`Match`, `roundMargin`, `kills`, `deaths`, `assists`, `combatScore`, `isAfk`, `deltaRR`, `tierStatus`). У `rank-calculator-service` немає власного життєвого циклу агрегатів чи окремої моделі збереження — він є чистим **Domain Service** для `match-analytics-service`.
- **Темп змін (Volatility) та спільні релізи:** Кожного разу, коли до моделі статистики матчу додається нове поле (наприклад, `combatScore` або `isAfk`), потрібно синхронно змінювати обидва сервіси: `MatchSubmissionRequest` і `RankCalculatorClient.RankCalculationRequest` у `match-analytics-service`, а також `RankCalculationRequest` і `RatingPolicy` у `rank-calculator-service`. Це класичний прояв **розподіленого моноліту (distributed monolith)** — сервіси змінюються й релізяться разом (lockstep deployment).
- **Висновок за критерієм:** Виділення `rank-calculator-service` в окремий мікросервіс на поточному етапі продукту не обґрунтоване межами Bounded Context.

### 2. Модель масштабованості Scale Cube (осі X, Y, Z)
- **Вісь X (Horizontal Duplication — клонування інстансів):** Формула розрахунку `deltaRR` займає мікросекунди CPU і не має власного стану. При зростанні навантаження на `POST /api/v1/matches/submit` Cloud Run автоматично клонує інстанси `match-analytics-service` по осі X (`max-instances=3` і більше), разом із якими пропорційно масштабується й in-process розрахунок рейтингу. Незалежне масштабування `rank-calculator-service` не дає переваг, оскільки частота його викликів суворо дорівнює `1:1` до кількості запитів `submitMatch`.
- **Вісь Y (Functional Decomposition — функціональний поділ):** Між `roster-service` (Tactical Draft & Identity) та `match-analytics-service` (Match Recording & Rating) функціональний поділ по осі Y **зберігається**, оскільки ці два домени мають різні патерни навантаження, власні БД та різні команди/контракти. Натомість функціональний поділ усередині `match-analytics-service` краще реалізувати на рівні **модульного моноліту** (окремий пакет `domain.rating` із `@Singleton` інтерфейсом `RatingPolicy`), а не окремого мережевого сервісу.
- **Вісь Z (Data Partitioning — шардування даних):** `rank-calculator-service` є stateless і не має власної БД, тому об'єднання не створює конфліктів шардування чи зв'язування схем БД. `analytics_db` залишається єдиною БД сервісу аналітики (принцип *Database-per-Service* не порушується).

### 3. Мережеві витрати, відмовостійкість та холодний старт (Cold Start)
- **Кількість синхронних HTTP-викликів:** У потоці `POST /api/v1/matches/submit` кількість міжсервісних синхронних HTTP-викликів зменшується з **3** (`GET /rosters/{id}`, `POST /calculate-rating`, `POST /rosters/{id}/archive`) до **2** (тільки до `roster-service`). Мережевий стрибок (DNS + TLS + HTTP + JSON серіалізація/десеріалізація) замінюється локальним викликом методу JVM (< 0.1 мс).
- **Холодний старт (`min-instances=0` у Cloud Run):** Повністю усувається каскадний cold start третього контейнера (~3–5 с економії на першому запиті після простою). Час відповіді в сценарії холодного старту стає помітно коротшим і стабільнішим.
- **Відмовостійкість:** Зникає цілий клас часткових відмов (timeouts, transient 503 при пробудженні `rank-calculator-service`, потреба у `@Retryable` на `RankCalculatorClient`, розсинхронізація `RANK_CALCULATOR_URL` під час деплою). Це зменшує ризик каскадних відмов у критичному шляху фіксації матчу.

### 4. Когнітивне навантаження та операційна складність
- **Модулі та репозиторії:** Кількість Gradle-підпроєктів, які потрібно збирати та деплоїти, зменшується з 3 до 2 (`roster-service`, `match-analytics-service`).
- **Бази даних:** Без змін — залишаються 2 бази Neon PostgreSQL (`roster_db`, `analytics_db`).
- **Конфігурації деплою та квоти:**
  - У `Makefile` (`deploy-cloud`) зникає етап `[1/4] Deploying rank-calculator-service` та передача змінних `RANK_CALCULATOR_URL` / `RANK_SERVICE_URL`.
  - Зменшується споживання квоти Google Artifact Registry (`cnu-repo`): 2 Docker-образи (~180–230 МБ) замість 3 (~250–350 МБ), що залишає більший запас у межах безкоштовного ліміту 0.5 ГБ.
  - Спрощується локальна розробка (`LOCAL_DEV_8GB_RAM.md`): розробнику потрібно запускати лише 2 JVM-процеси замість 3 (економія ~256–512 МБ RAM).
  - Тестування стає простішим: замість мокування HTTP-клієнта `RankCalculatorClient` можна тестувати реальну логіку розрахунку рейтингу в інтеграційних тестах `match-analytics-service`.

---

## Рішення (Decision)

Об'єднати функціональність `rank-calculator-service` у `match-analytics-service`, перейшовши до **двосервісної мікросервісної архітектури** з чіткою модульною межею всередині `match-analytics-service`:

### 1. Нові межі сервісів
- **`roster-service` (без змін):** володіє `roster_db`, керує складами, капітанством, JWT та HATEOAS `_links`.
- **`match-analytics-service` (розширений):** володіє `analytics_db`, приймає результати матчу (`POST /api/v1/matches/submit`), повертає історію (`GET /api/v1/matches/history/{playerId}`) та виконує розрахунок рейтингу in-process через внутрішній доменний модуль `ua.cdu.edu.fotius.fspm.valorant.analytics.domain.rating`.

### 2. Контракти взаємодії
- **Видаляється** внутрішній HTTP-контракт `POST /internal/v1/calculate-rating`, декларативний HTTP-клієнт `RankCalculatorClient` та змінні середовища `RANK_CALCULATOR_URL` / `RANK_SERVICE_URL`.
- **Впроваджується** локальний порт/інтерфейс `RatingCalculator` (із `@Singleton` реалізацією `CompetitiveRatingCalculator` та конфігурованими вагами у `application.yml`), який інжектується через `jakarta.inject.Inject` у `MatchApplicationService` / `MatchController`.
- **Зовнішні публічні API** (`POST /api/v1/matches/submit`, `GET /api/v1/matches/history/{playerId}`, `GET /api/v1/health` та HATEOAS `_links.submit_match`) залишаються **повністю зворотно сумісними** для `Frontend SPA` та `roster-service`.

### 3. Зберігання даних
- Схема `analytics_db` (`matches`, `match_players`) не потребує змін, оскільки розрахунок `deltaRR` та `tierStatus` залишається stateless-обчисленням перед транзакційним записом у БД.

### 4. Критерії зворотного виділення (Exit Criteria)
Зберігаючи `RatingCalculator` за чистим інтерфейсом у пакеті `domain.rating`, ми залишаємо легкий шлях назад. Повторне виділення `rank-calculator-service` стане виправданим, якщо:
1. Формула рейтингу перетвориться на важку ML-модель (наприклад, Python/PyTorch), що потребує іншого технологічного стеку або GPU.
2. З'являться інші споживачі розрахунку рейтингу (наприклад, `tournament-service`, `matchmaking-service`) з незалежним профілем навантаження.
3. Алгоритми балансування рейтингу почнуть оновлюватися щодня окремою data-science командою незалежно від релізів `match-analytics-service`.

---

## Наслідки (Trade-offs)

### Переваги (+)
- **Менша латентність та швидший Cold Start:** прибрано один синхронний HTTP-стрибок і пробудження третього контейнера Cloud Run (~3–5 с економії при холодному старті).
- **Вища відмовостійкість:** менше точок мережевих відмов, не потрібні ретраї та таймаути для розрахунку рейтингу.
- **Простіший деплой та нижче когнітивне навантаження:** 2 сервіси замість 3 у `Makefile`, Cloud Run та Artifact Registry (менше використання квоти 0.5 ГБ, менше RAM локально).
- **Усунення lockstep-деплою:** зміни в моделі статистики матчу та формулі RR робляться атомарно в одному модулі та проходять спільну компіляцію й тести.

### Компроміси та мінуси (-)
- **Втрата незалежного релізу формули рейтингу:** будь-яке оновлення коефіцієнтів `RatingPolicy` вимагає перезбірки й редеплою всього `match-analytics-service`.
- **Прив'язка до одного технологічного стеку (Java 25 / Micronaut):** неможливо переписати калькулятор рейтингу на іншу мову (наприклад, Python для ML-рейтингу) без повторного виділення в окремий сервіс.
- **Зв'язане масштабування (Axis X):** якщо в майбутньому алгоритм розрахунку стане CPU-інтенсивним, його не можна буде масштабувати окремо від I/O-навантаження запису в `analytics_db`.
- **Потрібна дисципліна модульності:** щоб код розрахунку не змішався з контролерами та SQL-запитами, команда має підтримувати чітку межу пакета `domain.rating` (порт `RatingCalculator`).
