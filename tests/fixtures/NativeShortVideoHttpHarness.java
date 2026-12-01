package local.fanhao.library;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.management.ManagementFactory;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

public final class NativeShortVideoHttpHarness {
  private interface ThrowingRunnable {
    void run() throws Exception;
  }

  private static final class SizedInputStream extends InputStream {
    private int remaining;

    SizedInputStream(int size) {
      remaining = size;
    }

    @Override
    public int read() {
      if (remaining == 0) return -1;
      remaining--;
      return 0;
    }

    @Override
    public int read(byte[] buffer, int offset, int length) {
      if (remaining == 0) return -1;
      int read = Math.min(length, remaining);
      Arrays.fill(buffer, offset, offset + read, (byte) 0);
      remaining -= read;
      return read;
    }
  }

  private static final class FakeConnection extends HttpURLConnection {
    private final int status;
    private final String contentType;
    private final String contentLength;
    private final InputStream input;
    private final InputStream error;

    FakeConnection(int status, String contentType, String contentLength, InputStream input, InputStream error)
        throws Exception {
      super(new URL("http://127.0.0.1/test"));
      this.status = status;
      this.contentType = contentType;
      this.contentLength = contentLength;
      this.input = input;
      this.error = error;
    }

    @Override public int getResponseCode() { return status; }
    @Override public String getContentType() { return contentType; }
    @Override public String getHeaderField(String name) {
      return "Content-Length".equalsIgnoreCase(name) ? contentLength : null;
    }
    @Override public InputStream getInputStream() { return input; }
    @Override public InputStream getErrorStream() { return error; }
    @Override public void disconnect() {}
    @Override public boolean usingProxy() { return false; }
    @Override public void connect() {}
  }

  public static void main(String[] args) throws Exception {
    verifyUtf8Boundary(8191, true);
    verifyUtf8Boundary(8192, false);
    verifyDeclaredOverflow();
    verifyChunkedOverflow();
    verifyImageTypeAndStatus();
    verifyNormalImage();
    verifyDeclaredLengthIsHint();
    verifyBodyAllocation(Arrays.asList(args).contains("--measure-allocation"));
    System.out.println("native-short-video-http: ok");
  }

  private static void verifyUtf8Boundary(int asciiPrefixBytes, boolean success) throws Exception {
    String expected = "a".repeat(asciiPrefixBytes) + "中文";
    byte[] body = expected.getBytes(StandardCharsets.UTF_8);
    FakeConnection connection = new FakeConnection(
      success ? 200 : 400,
      "application/json; charset=utf-8",
      String.valueOf(body.length),
      success ? new ByteArrayInputStream(body) : null,
      success ? null : new ByteArrayInputStream(body)
    );
    String actual = NativeShortVideoHttpResponse.readUtf8(connection, success, body.length);
    check(expected.equals(actual), "UTF-8 must survive a three-byte Chinese character at byte " + asciiPrefixBytes);
  }

  private static void verifyDeclaredOverflow() throws Exception {
    int max = NativeShortVideoImageLoader.MAX_IMAGE_BYTES;
    FakeConnection connection = new FakeConnection(
      200,
      "image/jpeg",
      String.valueOf((long) max + 1L),
      new ByteArrayInputStream(new byte[] { 1 }),
      null
    );
    expectThrows(NativeShortVideoHttpResponse.BodyTooLargeException.class,
      () -> NativeShortVideoImageLoader.read(connection),
      "declared image overflow must fail before reading");
  }

  private static void verifyChunkedOverflow() throws Exception {
    int max = NativeShortVideoImageLoader.MAX_IMAGE_BYTES;
    FakeConnection connection = new FakeConnection(200, "image/webp", null, new SizedInputStream(max + 1), null);
    expectThrows(NativeShortVideoHttpResponse.BodyTooLargeException.class,
      () -> NativeShortVideoImageLoader.read(connection),
      "unknown-length image overflow must fail while streaming");
  }

  private static void verifyImageTypeAndStatus() throws Exception {
    FakeConnection nonImage = new FakeConnection(
      200, "text/html", "2", new ByteArrayInputStream(new byte[] { 1, 2 }), null);
    expectThrows(IOException.class, () -> NativeShortVideoImageLoader.read(nonImage),
      "non-image Content-Type must be rejected");

    FakeConnection failed = new FakeConnection(
      404, "image/png", "0", new ByteArrayInputStream(new byte[0]), null);
    expectThrows(IOException.class, () -> NativeShortVideoImageLoader.read(failed),
      "non-success image status must be rejected");
  }

  private static void verifyNormalImage() throws Exception {
    byte[] expected = new byte[] { (byte) 0x89, 0x50, 0x4e, 0x47 };
    FakeConnection connection = new FakeConnection(
      200,
      "image/png; charset=binary",
      String.valueOf(expected.length),
      new ByteArrayInputStream(expected),
      null
    );
    check(Arrays.equals(expected, NativeShortVideoImageLoader.read(connection)), "normal image bytes must pass unchanged");
  }

  private static void verifyDeclaredLengthIsHint() throws Exception {
    byte[] body = new byte[21 * 1024 + 1];
    for (int i = 0; i < body.length; i++) body[i] = (byte) (i % 17);
    for (String length : new String[] { "0", "19", "20000", "65536", "invalid", "-5", null }) {
      FakeConnection connection = new FakeConnection(200, "image/jpeg", length, new ByteArrayInputStream(body), null);
      check(Arrays.equals(body, NativeShortVideoImageLoader.read(connection)), "body bytes stay exact with Content-Length " + length);
    }
    int max = body.length - 1;
    FakeConnection over = new FakeConnection(200, "image/jpeg", String.valueOf(max), new ByteArrayInputStream(body), null);
    expectThrows(NativeShortVideoHttpResponse.BodyTooLargeException.class,
      () -> NativeShortVideoHttpResponse.readBytes(over, true, max), "an understated length does not bypass the actual byte limit");
  }

  private static void verifyBodyAllocation(boolean measureOnly) throws Exception {
    java.lang.management.ThreadMXBean threadStats = ManagementFactory.getThreadMXBean();
    if (!(threadStats instanceof com.sun.management.ThreadMXBean)) return;
    com.sun.management.ThreadMXBean stats = (com.sun.management.ThreadMXBean) threadStats;
    if (!stats.isThreadAllocatedMemorySupported()) return;
    stats.setThreadAllocatedMemoryEnabled(true);
    for (int size : new int[] { 96 * 1024, 640 * 1024 }) {
      byte[] body = new byte[size];
      body[0] = 1;
      body[size - 1] = 1;
      ByteArrayInputStream input = new ByteArrayInputStream(body);
      FakeConnection connection = new FakeConnection(200, "image/jpeg", String.valueOf(size), input, null);
      int checksum = 0;
      for (int i = 0; i < 48; i++) {
        input.reset();
        checksum += NativeShortVideoImageLoader.read(connection)[size - 1];
      }
      long thread = Thread.currentThread().getId();
      long before = stats.getThreadAllocatedBytes(thread);
      long start = System.nanoTime();
      int samples = 64;
      for (int i = 0; i < samples; i++) {
        input.reset();
        byte[] bytes = NativeShortVideoImageLoader.read(connection);
        checksum += bytes[0] + bytes[bytes.length - 1];
      }
      double elapsedMs = (System.nanoTime() - start) / 1_000_000.0;
      long allocated = (stats.getThreadAllocatedBytes(thread) - before) / samples;
      check(checksum == 48 + samples * 2, "synthetic frame boundaries must match");
      System.out.printf("native HTTP frame %d bytes: %d allocated/read, %.2f ms for %d reads%n", size, allocated, elapsedMs, samples);
      if (!measureOnly) check(allocated <= size + 24 * 1024, "a correctly declared frame must avoid whole-body intermediate copies");
    }
  }

  private static void expectThrows(Class<? extends Throwable> type, ThrowingRunnable action, String message)
      throws Exception {
    try {
      action.run();
    } catch (Throwable error) {
      if (type.isInstance(error)) return;
      throw new AssertionError(message + ": wrong exception " + error, error);
    }
    throw new AssertionError(message + ": no exception");
  }

  private static void check(boolean condition, String message) {
    if (!condition) throw new AssertionError(message);
  }
}
