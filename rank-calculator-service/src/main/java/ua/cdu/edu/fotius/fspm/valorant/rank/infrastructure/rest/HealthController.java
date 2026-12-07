package ua.cdu.edu.fotius.fspm.valorant.rank.infrastructure.rest;

import io.micronaut.http.HttpResponse;
import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;
import io.micronaut.serde.annotation.Serdeable;

@Controller("/api/v1/health")
public class HealthController {

    private static final String SERVICE_NAME = "rank-calculator-service";

    @Serdeable
    public record HealthResponse(String status, String service, String database) {}

    @Get
    public HttpResponse<HealthResponse> health() {
        return HttpResponse.ok(new HealthResponse("UP", SERVICE_NAME, "N/A"));
    }
}
