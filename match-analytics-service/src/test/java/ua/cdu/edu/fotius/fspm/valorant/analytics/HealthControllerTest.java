package ua.cdu.edu.fotius.fspm.valorant.analytics;

import io.micronaut.http.HttpRequest;
import io.micronaut.http.HttpStatus;
import io.micronaut.http.client.HttpClient;
import io.micronaut.http.client.annotation.Client;
import io.micronaut.test.extensions.junit5.annotation.MicronautTest;
import jakarta.inject.Inject;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

@MicronautTest
class HealthControllerTest {

    @Inject
    @Client("/")
    HttpClient client;

    @Test
    @DisplayName("WHEN requesting GET /api/v1/health THEN 200 OK with PostgreSQL database UP")
    void testHealthReturns200WithDatabaseUp() {
        var res = client.toBlocking().exchange(HttpRequest.GET("/api/v1/health"), String.class);
        assertEquals(HttpStatus.OK, res.getStatus());
        assertTrue(res.body().contains("\"status\":\"UP\""), "Unexpected body: " + res.body());
        assertTrue(res.body().contains("\"service\":\"match-analytics-service\""), "Unexpected body: " + res.body());
        assertTrue(res.body().contains("\"database\":\"UP\""), "Unexpected body: " + res.body());
    }
}
