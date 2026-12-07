import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart' show TickerCanceled, TickerFuture;

import '../i18n/i18n.dart' show tr;
import '../services/sound_service.dart';

/// Default icon of each prize type (the admin can set its own emoji per prize).
const Map<String, String> kPrizeTypeIcon = {
  'POINTS': '🪙',
  'BONUS_POINTS': '✨',
  'VIP_DAYS': '👑',
  'VIP_DISCOUNT': '🏷️',
  'VIP_UPGRADE': '⏫',
  'CUSTOM': '🎁',
  'GIFT': '🎁',
  'NOTHING': '🍀',
};

String prizeIcon(Map<String, dynamic> p) {
  final own = '${p['icon'] ?? ''}'.trim();
  if (own.isNotEmpty) return own;
  return kPrizeTypeIcon['${p['type'] ?? 'POINTS'}'] ?? '🎁';
}

/// Which segment is under the pointer (top centre) when the wheel is rotated by [theta] radians clockwise.
/// Segment 0 starts at the top and the segments follow clockwise.
int wheelIndexUnderPointer(double theta, int count) {
  if (count <= 0) return 0;
  final segment = 2 * pi / count;
  var local = (-theta) % (2 * pi);
  if (local < 0) local += 2 * pi;
  return (local / segment).floor() % count;
}

/// The rotation to stop at so that segment [index] is under the pointer: at least [extraTurns] full turns
/// after [from], plus [jitter] radians (kept inside the segment by the caller) so every stop looks natural.
double wheelLandingAngle({required double from, required int index, required int count, double jitter = 0, int extraTurns = 2}) {
  if (count <= 0) return from;
  final segment = 2 * pi / count;
  final center = (index + .5) * segment;
  var need = (-center) % (2 * pi);
  if (need < 0) need += 2 * pi;
  var cur = from % (2 * pi);
  if (cur < 0) cur += 2 * pi;
  var delta = (need - cur) % (2 * pi);
  if (delta < 0) delta += 2 * pi;
  return from + delta + 2 * pi * extraTurns + jitter;
}

/// Constant-speed "free spin" used while the server decides, so the wheel moves the instant the button is pressed.
class _FreeSpin extends Simulation {
  static const double cruise = 1.7; // turns / second
  static const double ramp = .55; // seconds to reach cruising speed

  @override
  double x(double time) => time < ramp ? cruise * time * time / (2 * ramp) : cruise * ramp / 2 + cruise * (time - ramp);

  @override
  double dx(double time) => time < ramp ? cruise * time / ramp : cruise;

  @override
  bool isDone(double time) => false;
}

enum _Phase { idle, free, settle }

/// A prize wheel whose result ALWAYS comes from the server. The app never picks a prize:
/// [PrizeWheelState.startFree] turns while the request runs, [PrizeWheelState.landOn] decelerates onto the
/// segment the server chose, [PrizeWheelState.coastToStop] stops gently when there is no result.
class PrizeWheel extends StatefulWidget {
  final List<Map<String, dynamic>> segments;
  final double size;
  final bool spinning;
  /// Hub colour accents (the referral wheel has its own look).
  final List<Color> rimColors;
  final Color hubColor;
  /// Called when the pointer passes a divider (default: the tick sound; [speed] 0..1).
  final void Function(double speed)? onTick;
  const PrizeWheel({
    super.key,
    required this.segments,
    required this.size,
    this.spinning = false,
    this.onTick,
    this.rimColors = const [Color(0xffffd166), Color(0xffffffff), Color(0xffa78bfa), Color(0xffffd166)],
    this.hubColor = const Color(0xffffd166),
  });

  @override
  State<PrizeWheel> createState() => PrizeWheelState();
}

class PrizeWheelState extends State<PrizeWheel> with TickerProviderStateMixin {
  final Random _rng = Random();
  late final AnimationController _free = AnimationController.unbounded(vsync: this);
  late final AnimationController _settle = AnimationController(vsync: this, duration: const Duration(milliseconds: 4300));
  late final AnimationController _kick = AnimationController(vsync: this, duration: const Duration(milliseconds: 170));
  _Phase _phase = _Phase.idle;
  double _base = 0;
  double _settleFrom = 0;
  double _settleTo = 0;
  int _lastTickIndex = -1;
  double _lastTheta = 0;
  DateTime _lastFrameAt = DateTime.now();

  double get theta {
    switch (_phase) {
      case _Phase.idle:
        return _base;
      case _Phase.free:
        return _base + _free.value * 2 * pi;
      case _Phase.settle:
        return _settleFrom + (_settleTo - _settleFrom) * Curves.easeOutCubic.transform(_settle.value);
    }
  }

  int get count => widget.segments.length;

  /// The segment under the pointer right now.
  int get indexUnderPointer => wheelIndexUnderPointer(theta, count);

  @override
  void initState() {
    super.initState();
    _free.addListener(_onFrame);
    _settle.addListener(_onFrame);
    _kick.addListener(() { if (mounted) setState(() {}); });
  }

  @override
  void dispose() {
    _free.dispose();
    _settle.dispose();
    _kick.dispose();
    super.dispose();
  }

  void _onFrame() {
    if (_phase == _Phase.idle || count == 0) return;
    final t = theta;
    final now = DateTime.now();
    final dt = now.difference(_lastFrameAt).inMicroseconds / 1e6;
    var speed = 0.0;
    if (dt > 0) speed = ((((t - _lastTheta).abs() / (2 * pi)) / dt) / 1.8).clamp(0.0, 1.0).toDouble();
    _lastFrameAt = now;
    _lastTheta = t;
    final idx = wheelIndexUnderPointer(t, count);
    if (idx != _lastTickIndex) {
      if (_lastTickIndex != -1) {
        final tick = widget.onTick;
        if (tick != null) {
          tick(speed);
        } else {
          SoundService.instance.playWheelTick(speed: speed);
        }
        _kick.forward(from: 0);
      }
      _lastTickIndex = idx;
    }
    if (mounted) setState(() {});
  }

  /// Starts turning at once (the request to the server runs meanwhile).
  void startFree() {
    if (count == 0) return;
    _phase = _Phase.free;
    _lastTickIndex = wheelIndexUnderPointer(_base, count);
    _lastTheta = _base;
    _lastFrameAt = DateTime.now();
    _free.value = 0;
    _free.animateWith(_FreeSpin());
  }

  /// Decelerates onto segment [index] (the server's result).
  Future<void> landOn(int index) async {
    if (count == 0) return;
    final from = theta;
    _free.stop();
    final seg = 2 * pi / count;
    final jitter = (_rng.nextDouble() - .5) * seg * .56; // stays inside the segment
    _settleFrom = from;
    _settleTo = wheelLandingAngle(from: from, index: index.clamp(0, count - 1), count: count, jitter: jitter);
    _phase = _Phase.settle;
    _settle.duration = const Duration(milliseconds: 4300);
    if (!await _played(_settle.forward(from: 0))) return;
    _base = _settleTo;
    _phase = _Phase.idle;
    if (mounted) setState(() {});
  }

  /// Waits for an animation; false when it was cut short (the wheel left the screen, or a newer
  /// landing took over). A plain `await` would never return then, and the screen would stay "spinning".
  Future<bool> _played(TickerFuture run) async {
    try {
      await run.orCancel;
      return true;
    } on TickerCanceled {
      return false;
    }
  }

  /// Stops gently without a result (the request failed or the result is not on this wheel).
  Future<void> coastToStop() async {
    final from = theta;
    _free.stop();
    _settleFrom = from;
    _settleTo = from + 2 * pi * .8;
    _phase = _Phase.settle;
    _settle.duration = const Duration(milliseconds: 1100);
    if (!await _played(_settle.forward(from: 0))) return;
    _base = _settleTo;
    _phase = _Phase.idle;
    _settle.duration = const Duration(milliseconds: 4300);
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final size = widget.size;
    final kick = -0.42 * (1 - Curves.easeOut.transform(_kick.value));
    return SizedBox(
      width: size,
      height: size + 22,
      child: Stack(
        alignment: Alignment.topCenter,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 22),
            child: Transform.rotate(
              angle: theta,
              child: SizedBox(
                width: size,
                height: size,
                child: CustomPaint(painter: _WheelPainter(widget.segments, widget.rimColors)),
              ),
            ),
          ),
          Positioned(top: 22 + size / 2 - 28, child: _Hub(spinning: widget.spinning, color: widget.hubColor)),
          Transform.rotate(angle: kick, alignment: Alignment.topCenter, child: const _Pointer()),
        ],
      ),
    );
  }
}

class _Pointer extends StatelessWidget {
  const _Pointer();

  @override
  Widget build(BuildContext context) => CustomPaint(size: const Size(40, 48), painter: _PointerPainter());
}

class _PointerPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final path = Path()
      ..moveTo(size.width / 2, size.height)
      ..lineTo(size.width * .06, size.height * .2)
      ..quadraticBezierTo(size.width / 2, -size.height * .16, size.width * .94, size.height * .2)
      ..close();
    canvas.drawShadow(path, Colors.black, 6, true);
    canvas.drawPath(
      path,
      Paint()..shader = const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xffffe08a), Color(0xffff7a00)]).createShader(Offset.zero & size),
    );
    canvas.drawCircle(Offset(size.width / 2, size.height * .3), 5, Paint()..color = const Color(0xff111827));
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

class _Hub extends StatelessWidget {
  final bool spinning;
  final Color color;
  const _Hub({required this.spinning, required this.color});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 56,
      height: 56,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: const Color(0xff111827),
        border: Border.all(color: color, width: 3),
        boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: .4), blurRadius: 10)],
      ),
      alignment: Alignment.center,
      child: Icon(spinning ? Icons.autorenew_rounded : Icons.star_rounded, color: color, size: 26),
    );
  }
}

class _WheelPainter extends CustomPainter {
  final List<Map<String, dynamic>> segments;
  final List<Color> rim;
  const _WheelPainter(this.segments, this.rim);

  static final RegExp _arabic = RegExp(r'[؀-ۿ]');

  @override
  void paint(Canvas canvas, Size size) {
    if (segments.isEmpty) return;
    final center = size.center(Offset.zero);
    final radius = size.width / 2 - 7;
    final count = segments.length;
    final segment = 2 * pi / count;
    final fontSize = count <= 6 ? 12.5 : count <= 8 ? 11.5 : count <= 10 ? 10.5 : 9.5;

    canvas.drawCircle(center.translate(0, 10), radius + 3, Paint()
      ..color = Colors.black.withValues(alpha: .48)
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 18));
    canvas.drawCircle(center, radius + 2, Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 11
      ..shader = SweepGradient(colors: rim).createShader(Rect.fromCircle(center: center, radius: radius)));

    for (int i = 0; i < count; i++) {
      final p = segments[i];
      final color = _toColor(p['color']);
      final start = -pi / 2 + i * segment;
      final rect = Rect.fromCircle(center: center, radius: radius);
      canvas.drawArc(rect, start, segment - .018, true, Paint()
        ..style = PaintingStyle.fill
        ..shader = LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color.lerp(color, Colors.white, .16)!, Color.lerp(color, Colors.black, .18)!]).createShader(rect));
      canvas.drawLine(center, Offset(center.dx + radius * cos(start), center.dy + radius * sin(start)), Paint()
        ..color = Colors.white.withValues(alpha: .36)
        ..strokeWidth = 2.2);

      final label = tr('${p['label'] ?? ''}');
      final short = label.length > 14 ? '${label.substring(0, 13)}…' : label;
      final a = start + segment / 2;
      // icon (outer) then label (inner), both along the radius
      final icon = TextPainter(text: TextSpan(text: prizeIcon(p), style: TextStyle(fontSize: fontSize + 6)), textDirection: TextDirection.ltr)..layout();
      final iconPos = Offset(center.dx + radius * .80 * cos(a), center.dy + radius * .80 * sin(a));
      canvas.save();
      canvas.translate(iconPos.dx, iconPos.dy);
      canvas.rotate(a + pi / 2);
      icon.paint(canvas, Offset(-icon.width / 2, -icon.height / 2));
      canvas.restore();
      final tp = TextPainter(
        text: TextSpan(text: short, style: TextStyle(color: Colors.white, fontSize: fontSize, fontWeight: FontWeight.w900, shadows: const [Shadow(color: Colors.black54, blurRadius: 4)])),
        textDirection: _arabic.hasMatch(short) ? TextDirection.rtl : TextDirection.ltr,
        textAlign: TextAlign.center,
        maxLines: 2,
        ellipsis: '…',
      )..layout(maxWidth: max(24.0, radius * .40));
      final pos = Offset(center.dx + radius * .55 * cos(a), center.dy + radius * .55 * sin(a));
      canvas.save();
      canvas.translate(pos.dx, pos.dy);
      canvas.rotate(a + pi / 2);
      tp.paint(canvas, Offset(-tp.width / 2, -tp.height / 2));
      canvas.restore();
    }

    canvas.drawCircle(center, radius, Paint()
      ..shader = RadialGradient(colors: [Colors.white.withValues(alpha: .22), Colors.transparent])
          .createShader(Rect.fromCircle(center: center.translate(-radius * .18, -radius * .22), radius: radius * .72)));
    for (int i = 0; i < 20; i++) {
      final a = -pi / 2 + i * (2 * pi / 20);
      final pt = Offset(center.dx + (radius + 7) * cos(a), center.dy + (radius + 7) * sin(a));
      canvas.drawCircle(pt, 4.6, Paint()
        ..color = rim.first.withValues(alpha: .22)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 7));
      canvas.drawCircle(pt, 2.2, Paint()..color = rim.first);
    }
  }

  Color _toColor(dynamic hex) {
    final value = '$hex';
    if (!RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(value)) return const Color(0xff64748b);
    return Color(int.parse(value.substring(1), radix: 16) | 0xff000000);
  }

  @override
  bool shouldRepaint(covariant _WheelPainter oldDelegate) => oldDelegate.segments != segments || oldDelegate.rim != rim;
}
