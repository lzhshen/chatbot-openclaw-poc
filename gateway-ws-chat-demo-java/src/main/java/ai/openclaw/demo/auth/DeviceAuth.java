package ai.openclaw.demo.auth;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.Signature;
import java.security.interfaces.EdECPrivateKey;
import java.security.interfaces.EdECPublicKey;
import java.security.spec.EdECPrivateKeySpec;
import java.security.spec.EdECPublicKeySpec;
import java.security.spec.EdECPoint;
import java.security.spec.NamedParameterSpec;
import java.util.Base64;
import java.util.List;

public final class DeviceAuth {
    private DeviceAuth() {
    }

    public static DeviceIdentity generateIdentity() {
        try {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
            KeyPair keyPair = generator.generateKeyPair();
            EdECPrivateKey privateKey = (EdECPrivateKey) keyPair.getPrivate();
            EdECPublicKey publicKey = (EdECPublicKey) keyPair.getPublic();
            byte[] publicBytes = publicKeyToRaw(publicKey);
            byte[] privateBytes = privateKey.getBytes().orElseThrow();
            String deviceId = sha256Hex(publicBytes);
            return new DeviceIdentity(
                deviceId,
                base64UrlEncode(publicBytes),
                base64UrlEncode(privateBytes)
            );
        } catch (Exception exception) {
            throw new IllegalStateException("Failed to generate device identity", exception);
        }
    }

    public static String buildPayloadV3(
        String deviceId,
        String clientId,
        String clientMode,
        String role,
        List<String> scopes,
        long signedAtMs,
        String token,
        String nonce,
        String platform,
        String deviceFamily
    ) {
        return String.join(
            "|",
            "v3",
            nullToEmpty(deviceId),
            nullToEmpty(clientId),
            nullToEmpty(clientMode),
            nullToEmpty(role),
            String.join(",", scopes),
            Long.toString(signedAtMs),
            nullToEmpty(token),
            nullToEmpty(nonce),
            nullToEmpty(platform),
            nullToEmpty(deviceFamily)
        );
    }

    public static String signPayload(String privateKeyBase64Url, String payload) {
        try {
            byte[] privateBytes = base64UrlDecode(privateKeyBase64Url);
            KeyFactory keyFactory = KeyFactory.getInstance("Ed25519");
            EdECPrivateKeySpec spec = new EdECPrivateKeySpec(NamedParameterSpec.ED25519, privateBytes);
            Signature signature = Signature.getInstance("Ed25519");
            signature.initSign(keyFactory.generatePrivate(spec));
            signature.update(payload.getBytes(StandardCharsets.UTF_8));
            return base64UrlEncode(signature.sign());
        } catch (Exception exception) {
            throw new IllegalStateException("Failed to sign device payload", exception);
        }
    }

    public static String fingerprintPublicKey(String publicKeyBase64Url) {
        return sha256Hex(base64UrlDecode(publicKeyBase64Url));
    }

    public static EdECPublicKey publicKeyFromBase64Url(String publicKeyBase64Url) {
        try {
            byte[] raw = base64UrlDecode(publicKeyBase64Url);
            boolean xOdd = (raw[31] & 0x80) != 0;
            byte[] yLittleEndian = raw.clone();
            yLittleEndian[31] &= 0x7f;
            BigInteger y = littleEndianToBigInteger(yLittleEndian);
            EdECPoint point = new EdECPoint(xOdd, y);
            KeyFactory keyFactory = KeyFactory.getInstance("Ed25519");
            return (EdECPublicKey) keyFactory.generatePublic(new EdECPublicKeySpec(NamedParameterSpec.ED25519, point));
        } catch (Exception exception) {
            throw new IllegalStateException("Failed to parse Ed25519 public key", exception);
        }
    }

    public static byte[] base64UrlDecode(String value) {
        return Base64.getUrlDecoder().decode(value);
    }

    public static String base64UrlEncode(byte[] value) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value);
    }

    private static byte[] publicKeyToRaw(EdECPublicKey publicKey) {
        EdECPoint point = publicKey.getPoint();
        byte[] yLittleEndian = toLittleEndian(point.getY(), 32);
        if (point.isXOdd()) {
            yLittleEndian[31] |= (byte) 0x80;
        }
        return yLittleEndian;
    }

    private static byte[] toLittleEndian(BigInteger value, int size) {
        byte[] bigEndian = value.toByteArray();
        byte[] littleEndian = new byte[size];
        for (int source = bigEndian.length - 1, target = 0; source >= 0 && target < size; source--, target++) {
            littleEndian[target] = bigEndian[source];
        }
        return littleEndian;
    }

    private static BigInteger littleEndianToBigInteger(byte[] littleEndian) {
        byte[] bigEndian = new byte[littleEndian.length];
        for (int index = 0; index < littleEndian.length; index++) {
            bigEndian[index] = littleEndian[littleEndian.length - index - 1];
        }
        return new BigInteger(1, bigEndian);
    }

    private static String sha256Hex(byte[] value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(value);
            StringBuilder builder = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                builder.append(Character.forDigit((b >> 4) & 0xf, 16));
                builder.append(Character.forDigit(b & 0xf, 16));
            }
            return builder.toString();
        } catch (Exception exception) {
            throw new IllegalStateException("Failed to hash public key", exception);
        }
    }

    private static String nullToEmpty(String value) {
        return value == null ? "" : value;
    }
}
