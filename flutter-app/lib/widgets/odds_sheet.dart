import 'package:flutter/material.dart' hide Text;
import 'package:url_launcher/url_launcher.dart';

import '../config/app_config.dart';
import '../i18n/tr_text.dart';
import '../services/api_client.dart';

/// v1.10: the published odds of a chance-based reward (Google Play: odds or the selection method must be disclosed
/// before the user takes part). The numbers come from the server (`GET /api/odds/me`): they are computed from exactly
/// the prizes and weights the server draws from for THIS user (VIP state and limits included).
/// [source] = 'LUCKY' | 'REFERRAL' | 'CHEST'.
class OddsButton extends StatelessWidget {
  final String source;
  const OddsButton({super.key, required this.source});

  @override
  Widget build(BuildContext context) => SizedBox(
    width: double.infinity,
    child: OutlinedButton.icon(
      key: Key('oddsButton_$source'),
      onPressed: () => showOddsSheet(context, source),
      icon: const Icon(Icons.percent_rounded),
      label: const Text('الاحتمالات وطريقة الاختيار'),
    ),
  );
}

/// A row of the odds table: label + chance in %.
class OddsRow {
  final String label;
  final double chancePct;
  const OddsRow(this.label, this.chancePct);
}

/// Pure: the rows to show for [source] from a `/api/odds/me` (or `/api/odds`) answer, highest chance first.
List<OddsRow> oddsRowsFor(Map<String, dynamic> d, String source, {bool english = false}) {
  List rows;
  if (source == 'CHEST') {
    rows = ((d['chest'] as Map?)?['rows'] as List?) ?? const [];
  } else {
    final mine = (d['mine'] as Map?)?[source] as Map?;
    rows = (mine?['rows'] as List?) ?? (((d['wheels'] as Map?)?[source] as Map?)?['standard'] as List?) ?? const [];
  }
  final out = <OddsRow>[];
  for (final r in rows) {
    if (r is! Map) continue;
    final label = english && r['labelEn'] != null ? '${r['labelEn']}' : '${r['label'] ?? ''}';
    final pct = double.tryParse('${r['chancePct']}') ?? 0;
    if (pct > 0) out.add(OddsRow(label, pct));
  }
  out.sort((a, b) => b.chancePct.compareTo(a.chancePct));
  return out;
}

/// "12.5%" / "12.50%" -> always two decimals, as on the public page.
String formatChance(double pct) => '${pct.toStringAsFixed(2)}%';

/// The public page with every table (no login): same host as the API, path /odds.
Uri publicOddsUri() {
  final api = Uri.parse(AppConfig.apiBaseUrl);
  return api.replace(path: '/odds', query: null);
}

Future<void> showOddsSheet(BuildContext context, String source) => showModalBottomSheet<void>(
  context: context,
  isScrollControlled: true,
  showDragHandle: true,
  builder: (_) => _OddsSheet(source: source),
);

class _OddsSheet extends StatefulWidget {
  final String source;
  const _OddsSheet({required this.source});
  @override
  State<_OddsSheet> createState() => _OddsSheetState();
}

class _OddsSheetState extends State<_OddsSheet> {
  Map<String, dynamic>? data;
  bool failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await ApiClient.instance.dio.get('/odds/me');
      if (!mounted) return;
      setState(() { data = Map<String, dynamic>.from(r.data as Map); failed = false; });
    } catch (_) {
      if (mounted) setState(() => failed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final lang = I18n.instance.lang;
    final d = data;
    final title = widget.source == 'CHEST' ? 'احتمالات الصندوق اليومي' : widget.source == 'REFERRAL' ? 'احتمالات عجلة الإحالات' : 'احتمالات عجلة الحظ';
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: .75,
      maxChildSize: .95,
      builder: (_, scroll) => ListView(
        key: const Key('oddsSheet'),
        controller: scroll,
        padding: const EdgeInsets.fromLTRB(18, 0, 18, 24),
        children: [
          Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
          const SizedBox(height: 6),
          const Text('هذه هي احتمالاتك الفعلية الآن، محسوبة على الخادم من الجوائز نفسها التي يتم السحب منها.', style: TextStyle(fontSize: 12.5, height: 1.4)),
          const SizedBox(height: 12),
          if (d == null && !failed) const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator())),
          if (failed) ...[
            const Text('تعذر تحميل الاحتمالات. تحقق من الاتصال وحاول مرة أخرى.'),
            TextButton(onPressed: () { setState(() => failed = false); _load(); }, child: const Text('إعادة المحاولة')),
          ],
          if (d != null) ...[
            ..._table(oddsRowsFor(d, widget.source, english: lang != 'ar')),
            if (widget.source == 'CHEST' && (d['chest'] as Map?)?['note'] is Map)
              Padding(padding: const EdgeInsets.only(top: 6), child: Text('${((d['chest'] as Map)['note'] as Map)[lang == 'ar' ? 'ar' : 'en'] ?? ''}', style: const TextStyle(fontSize: 12))),
            const SizedBox(height: 16),
            const Text('طريقة الاختيار', style: TextStyle(fontWeight: FontWeight.w900)),
            const SizedBox(height: 6),
            for (final t in (((d['method'] as Map?)?[lang == 'ar' ? 'ar' : 'en'] as List?) ?? const []))
              Padding(padding: const EdgeInsets.only(bottom: 6), child: Text('• $t', style: const TextStyle(fontSize: 13, height: 1.45))),
          ],
          const SizedBox(height: 8),
          TextButton.icon(
            onPressed: () => launchUrl(publicOddsUri(), mode: LaunchMode.externalApplication),
            icon: const Icon(Icons.open_in_new_rounded),
            label: const Text('عرض كل الجداول (VIP وغير VIP)'),
          ),
        ],
      ),
    );
  }

  List<Widget> _table(List<OddsRow> rows) {
    if (rows.isEmpty) return [const Text('لا توجد جوائز متاحة لك حالياً.')];
    return [
      for (final r in rows)
        Container(
          margin: const EdgeInsets.only(bottom: 6),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(borderRadius: BorderRadius.circular(12), border: Border.all(color: Colors.white.withValues(alpha: .12))),
          child: Row(children: [
            Expanded(child: Text(r.label, style: const TextStyle(fontWeight: FontWeight.w700))),
            Text(formatChance(r.chancePct), style: const TextStyle(fontWeight: FontWeight.w900)),
          ]),
        ),
    ];
  }
}
