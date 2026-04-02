package ai.openclaw.demo.auth;

import ai.openclaw.demo.util.Json;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public final class DeviceIdentityStore {
    private static final String IDENTITY_FILE = "device-identity.json";
    private static final String DEVICE_TOKEN_FILE = "device-token.json";

    private final Path stateDir;

    public DeviceIdentityStore(Path stateDir) {
        this.stateDir = stateDir;
    }

    public DeviceIdentity loadOrCreateIdentity() {
        try {
            Files.createDirectories(stateDir);
            Path file = stateDir.resolve(IDENTITY_FILE);
            if (Files.exists(file)) {
                try {
                    StoredIdentity stored = Json.readValue(Files.readString(file), StoredIdentity.class);
                    if (stored != null && stored.version == 1 && hasText(stored.publicKey) && hasText(stored.privateKey)) {
                        String derivedDeviceId = DeviceAuth.fingerprintPublicKey(stored.publicKey);
                        DeviceIdentity identity = new DeviceIdentity(derivedDeviceId, stored.publicKey, stored.privateKey);
                        if (!derivedDeviceId.equals(stored.deviceId)) {
                            writeIdentity(file, identity, stored.createdAtMs > 0 ? stored.createdAtMs : System.currentTimeMillis());
                        }
                        return identity;
                    }
                } catch (Exception ignored) {
                    // Regenerate if the file is broken.
                }
            }

            DeviceIdentity identity = DeviceAuth.generateIdentity();
            writeIdentity(file, identity, System.currentTimeMillis());
            return identity;
        } catch (IOException exception) {
            throw new IllegalStateException("Failed to load device identity", exception);
        }
    }

    public DeviceTokenRecord loadDeviceToken(String role) {
        Path file = stateDir.resolve(DEVICE_TOKEN_FILE);
        if (!Files.exists(file)) {
            return null;
        }

        try {
            StoredDeviceTokenFile stored = Json.readValue(Files.readString(file), StoredDeviceTokenFile.class);
            if (stored == null || stored.version != 1 || stored.tokens == null) {
                return null;
            }
            StoredToken token = stored.tokens.get(role);
            if (token == null || !hasText(token.token)) {
                return null;
            }
            List<String> scopes = token.scopes == null ? List.of() : token.scopes.stream().filter(DeviceIdentityStore::hasText).toList();
            return new DeviceTokenRecord(token.token, scopes, token.issuedAtMs);
        } catch (Exception ignored) {
            return null;
        }
    }

    public void storeDeviceToken(String role, String token, List<String> scopes, long issuedAtMs) {
        try {
            Files.createDirectories(stateDir);
            Path file = stateDir.resolve(DEVICE_TOKEN_FILE);
            StoredDeviceTokenFile next = new StoredDeviceTokenFile();
            next.version = 1;
            next.tokens = new HashMap<>();

            if (Files.exists(file)) {
                try {
                    StoredDeviceTokenFile existing = Json.readValue(Files.readString(file), StoredDeviceTokenFile.class);
                    if (existing != null && existing.version == 1 && existing.tokens != null) {
                        next.tokens.putAll(existing.tokens);
                    }
                } catch (Exception ignored) {
                    // Overwrite broken file.
                }
            }

            StoredToken storedToken = new StoredToken();
            storedToken.token = token;
            storedToken.scopes = new ArrayList<>(scopes);
            storedToken.issuedAtMs = issuedAtMs;
            next.tokens.put(role, storedToken);

            Files.writeString(file, Json.writePrettyString(next));
        } catch (IOException exception) {
            throw new IllegalStateException("Failed to store device token", exception);
        }
    }

    private void writeIdentity(Path file, DeviceIdentity identity, long createdAtMs) throws IOException {
        StoredIdentity stored = new StoredIdentity();
        stored.version = 1;
        stored.deviceId = identity.deviceId();
        stored.publicKey = identity.publicKey();
        stored.privateKey = identity.privateKey();
        stored.createdAtMs = createdAtMs;
        Files.writeString(file, Json.writePrettyString(stored));
    }

    private static boolean hasText(String value) {
        return value != null && !value.trim().isEmpty();
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    static class StoredIdentity {
        public int version;
        public String deviceId;
        public String publicKey;
        public String privateKey;
        public long createdAtMs;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    static class StoredDeviceTokenFile {
        public int version;
        public Map<String, StoredToken> tokens;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    static class StoredToken {
        public String token;
        public List<String> scopes;
        public long issuedAtMs;
    }
}
