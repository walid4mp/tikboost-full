import 'dart:math';

final Random _rng = Random.secure();

/// A random RFC 4122 version-4 UUID (36 characters).
///
/// Used as the idempotency key of a wheel spin: the server pays a given
/// `requestId` at most once and, if the same id is sent again (for example
/// after a network timeout), it replays the first result instead of paying
/// twice. Generate ONE id per tap and reuse it for the retry of that tap.
String newRequestId() {
  final b = List<int>.generate(16, (_) => _rng.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-'
      '${h.substring(16, 20)}-${h.substring(20)}';
}
