import 'dart:async';

import 'package:flutter/material.dart';

import '../i18n/i18n.dart';

/// Remaining time as `HH:MM:SS`, or `N <day> HH:MM:SS` above 24 hours.
/// A target in the past gives `00:00:00`. Pure function (unit-tested).
String formatRemaining(Duration d, {String day = 'يوم'}) {
  final left = d.isNegative ? Duration.zero : d;
  final days = left.inDays;
  final h = left.inHours.remainder(24).toString().padLeft(2, '0');
  final m = left.inMinutes.remainder(60).toString().padLeft(2, '0');
  final s = left.inSeconds.remainder(60).toString().padLeft(2, '0');
  return days > 0 ? '$days $day $h:$m:$s' : '$h:$m:$s';
}

/// A live countdown to [target] (device clock). Build the target from the
/// server's "seconds left" value (`DateTime.now().add(...)`) so a wrong phone
/// clock cannot shift it. [onDone] fires once when the countdown reaches zero.
class CountdownText extends StatefulWidget {
  final DateTime target;
  final String prefix;
  final TextStyle? style;
  final TextAlign? textAlign;
  final VoidCallback? onDone;

  const CountdownText({
    super.key,
    required this.target,
    this.prefix = '',
    this.style,
    this.textAlign,
    this.onDone,
  });

  @override
  State<CountdownText> createState() => _CountdownTextState();
}

class _CountdownTextState extends State<CountdownText> {
  Timer? _timer;
  bool _fired = false;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) => _tick());
  }

  @override
  void didUpdateWidget(CountdownText oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.target != widget.target) _fired = false;
  }

  void _tick() {
    if (!mounted) return;
    if (!_fired && !widget.target.isAfter(DateTime.now())) {
      _fired = true;
      widget.onDone?.call();
    }
    setState(() {});
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final left = widget.target.difference(DateTime.now());
    final prefix = widget.prefix.isEmpty ? '' : '${tr(widget.prefix)} ';
    return Text(
      '$prefix${formatRemaining(left, day: tr('يوم'))}',
      style: widget.style,
      textAlign: widget.textAlign,
    );
  }
}
