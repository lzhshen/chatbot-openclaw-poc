package ai.openclaw.demo.auth;

import java.util.List;

public record DeviceTokenRecord(
    String token,
    List<String> scopes,
    long issuedAtMs
) {
}
