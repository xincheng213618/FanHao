package local.fanhao.library;

/** Finger travel and release velocity are positive toward the next item. */
final class NativeShortVideoSwipe {
  private NativeShortVideoSwipe() {}

  static int direction(float distanceDp, float velocityDpPerSecond, float pageFraction) {
    float distance = Math.abs(distanceDp);
    float speed = Math.copySign(1f, distanceDp) * velocityDpPerSecond;
    if (distance < 16f) return 0;
    // Let the user pull a tentative swipe back, without launching the opposite page.
    if (speed <= -600f && Math.abs(pageFraction) < 0.5f) return 0;
    if (distance >= 56f || (distance >= 24f && speed >= 650f)) return distanceDp > 0 ? 1 : -1;
    return 0;
  }

  static int durationMs(float remainingFraction, float velocityDpPerSecond) {
    float travel = Math.min(1f, Math.abs(remainingFraction));
    float speed = Math.min(1f, Math.abs(velocityDpPerSecond) / 3200f);
    return Math.round(140f + 140f * travel - 64f * travel * speed);
  }
}
