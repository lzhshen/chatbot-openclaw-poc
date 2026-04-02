package ai.openclaw.demo.auth;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DeviceIdentityStoreTest {
    @TempDir
    Path tempDir;

    @Test
    void identityIsPersistedAndReused() {
        DeviceIdentityStore store = new DeviceIdentityStore(tempDir);
        DeviceIdentity first = store.loadOrCreateIdentity();
        DeviceIdentity second = store.loadOrCreateIdentity();

        assertEquals(first.deviceId(), second.deviceId());
        assertEquals(first.publicKey(), second.publicKey());
        assertEquals(first.privateKey(), second.privateKey());
        assertEquals(first.deviceId(), DeviceAuth.fingerprintPublicKey(first.publicKey()));
        assertTrue(Files.exists(tempDir.resolve("device-identity.json")));
    }

    @Test
    void deviceTokenRoundTrip() {
        DeviceIdentityStore store = new DeviceIdentityStore(tempDir);
        store.storeDeviceToken("operator", "device-token", List.of("operator.read", "operator.write"), 12345L);

        DeviceTokenRecord token = store.loadDeviceToken("operator");
        assertNotNull(token);
        assertEquals("device-token", token.token());
        assertEquals(List.of("operator.read", "operator.write"), token.scopes());
        assertEquals(12345L, token.issuedAtMs());
    }
}
