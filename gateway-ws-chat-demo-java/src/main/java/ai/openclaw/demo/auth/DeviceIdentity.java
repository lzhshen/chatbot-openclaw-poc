package ai.openclaw.demo.auth;

public record DeviceIdentity(
    String deviceId,
    String publicKey,
    String privateKey
) {
}
