package local.fanhao.library;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

final class NativeShortVideoHttpResponse {
  static final int MAX_JSON_BYTES = 1024 * 1024;
  private static final int INITIAL_BODY_CAPACITY = 16 * 1024;
  private static final int READ_CHUNK_BYTES = 8 * 1024;

  static final class BodyTooLargeException extends IOException {
    BodyTooLargeException(int maxBytes) {
      super("HTTP response exceeds " + maxBytes + " bytes");
    }
  }

  private NativeShortVideoHttpResponse() {}

  static String readUtf8(HttpURLConnection connection, boolean success) throws IOException {
    return readUtf8(connection, success, MAX_JSON_BYTES);
  }

  static String readUtf8(HttpURLConnection connection, boolean success, int maxBytes) throws IOException {
    return new String(readBytes(connection, success, maxBytes), StandardCharsets.UTF_8);
  }

  static String readUtf8(InputStream input, int maxBytes) throws IOException {
    return new String(readBytes(input, maxBytes), StandardCharsets.UTF_8);
  }

  static byte[] readBytes(HttpURLConnection connection, boolean success, int maxBytes) throws IOException {
    int declaredLength = readDeclaredLength(connection, maxBytes);
    InputStream stream = success ? connection.getInputStream() : connection.getErrorStream();
    if (stream == null) return new byte[0];
    try (InputStream input = stream) {
      return readBytes(input, maxBytes, declaredLength);
    }
  }

  static byte[] readBytes(InputStream input, int maxBytes) throws IOException {
    if (maxBytes < 1) throw new IllegalArgumentException("maxBytes must be positive");
    return readBytes(input, maxBytes, -1);
  }

  private static byte[] readBytes(InputStream input, int maxBytes, int declaredLength) throws IOException {
    int initial = Math.min(maxBytes, INITIAL_BODY_CAPACITY);
    if (declaredLength >= 0) initial = Math.min(initial, declaredLength);
    byte[] body = new byte[initial];
    int total = 0;
    while (true) {
      if (total == body.length) {
        int next = input.read();
        if (next < 0) break;
        if (total == maxBytes) throw new BodyTooLargeException(maxBytes);
        // Probe for actual data before growing, including at the declared end.
        int capacity = declaredLength > total ? declaredLength
          : total + Math.min(maxBytes - total, Math.max(total, INITIAL_BODY_CAPACITY));
        body = Arrays.copyOf(body, capacity);
        body[total++] = (byte) next;
      } else {
        int count = input.read(body, total, Math.min(READ_CHUNK_BYTES, body.length - total));
        if (count < 0) break;
        total += count;
      }
    }
    return total == body.length ? body : Arrays.copyOf(body, total);
  }

  private static int readDeclaredLength(HttpURLConnection connection, int maxBytes) throws IOException {
    if (maxBytes < 1) throw new IllegalArgumentException("maxBytes must be positive");
    String value = connection.getHeaderField("Content-Length");
    if (value != null && value.trim().length() != 0) {
      try {
        long length = Long.parseLong(value.trim());
        if (length > maxBytes) throw new BodyTooLargeException(maxBytes);
        if (length >= 0) return (int) length;
      } catch (NumberFormatException ignored) {}
    }
    return -1;
  }
}
