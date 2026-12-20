package local.fanhao.library;

import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSourceInputStream;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.SimpleCache;
import java.io.IOException;
import java.nio.ByteBuffer;

/** Locate a possible trailing MP4 index using only the already cached header. */
@UnstableApi
final class NativeShortVideoMp4Index {
  static final long MAX_TAIL_BYTES = 512L * 1024L;
  private static final int HEADER_BYTES = 4096;

  private NativeShortVideoMp4Index() {}

  static long find(SimpleCache cache, DataSpec head, long fileSize) {
    if (fileSize <= head.length) return 0;
    // No upstream and no cache writes. The prefix may have been evicted
    // between the progress callback and this read.
    CacheDataSource local = new CacheDataSource.Factory().setCache(cache)
      .setCacheWriteDataSinkFactory(null).createDataSource();
    try (DataSourceInputStream input = new DataSourceInputStream(local, head.subrange(0, HEADER_BYTES))) {
      byte[] header = new byte[HEADER_BYTES];
      int count = 0;
      while (count < header.length) {
        int read = input.read(header, count, header.length - count);
        if (read <= 0) break;
        count += read;
      }
      return offset(ByteBuffer.wrap(header, 0, count), head.length, fileSize);
    } catch (IOException | RuntimeException ignored) {
      return 0;
    }
  }

  static long offset(ByteBuffer header, long headLength, long fileSize) {
    // Only walk complete top-level box headers. Never scan the payload for
    // magic bytes or issue a seek based on an unbounded or truncated box.
    while (header.remaining() >= 8) {
      int start = header.position();
      long size = header.getInt() & 0xffffffffL;
      int type = header.getInt();
      if (start == 0 && type != 0x66747970) return 0; // ftyp
      if (type == 0x6d6f6f76) return 0; // moov already precedes the media
      if (size == 1) {
        if (header.remaining() < 8) return 0;
        size = header.getLong();
      }
      if (size < header.position() - start || size > fileSize - start) return 0;
      long end = start + size;
      if (type == 0x6d646174) { // mdat
        long tail = fileSize - end;
        return end >= headLength && tail >= 8 && tail <= MAX_TAIL_BYTES ? end : 0;
      }
      if (end > header.limit()) return 0;
      header.position((int) end);
    }
    return 0;
  }
}
