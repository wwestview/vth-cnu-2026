package ua.cdu.edu.fotius.fspm.valorant.analytics.infrastructure.rest;

import io.micronaut.http.HttpResponse;
import io.micronaut.http.HttpStatus;
import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;
import io.micronaut.scheduling.TaskExecutors;
import io.micronaut.scheduling.annotation.ExecuteOn;
import io.micronaut.serde.annotation.Serdeable;
import jakarta.inject.Inject;
import org.jdbi.v3.core.Jdbi;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

@Controller("/api/v1/health")
public class HealthController {

    private static final Logger log = LoggerFactory.getLogger(HealthController.class);
    private static final String SERVICE_NAME = "match-analytics-service";

    private final Jdbi jdbi;

    @Inject
    public HealthController(Jdbi jdbi) {
        this.jdbi = jdbi;
    }

    @Serdeable
    public record HealthResponse(String status, String service, String database) {}

    @Get
    @ExecuteOn(TaskExecutors.BLOCKING)
    public HttpResponse<HealthResponse> health() {
        try {
            Integer result = jdbi.withHandle(handle ->
                handle.createQuery("SELECT 1").mapTo(Integer.class).one()
            );
            if (Integer.valueOf(1).equals(result)) {
                return HttpResponse.ok(new HealthResponse("UP", SERVICE_NAME, "UP"));
            }
            return HttpResponse.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(new HealthResponse("DOWN", SERVICE_NAME, "DOWN"));
        } catch (Exception e) {
            log.error("Health check failed for {}: database connectivity error", SERVICE_NAME, e);
            return HttpResponse.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(new HealthResponse("DOWN", SERVICE_NAME, "DOWN"));
        }
    }
}
