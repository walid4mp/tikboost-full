// Translations added with v1.8.0 (Google Play Billing only, restore purchases, VIP source, fair-draw rules, referral
// history, Google sign-up with an invite code). Format: Arabic source -> [English, Français].
import 'i18n.dart' show TrRule;

const Map<String, List<String>> kTrV18 = <String, List<String>>{
  // shop (Google Play only)
  'اشترك': ['Subscribe', "S'abonner"],
  'نشط': ['Active', 'Actif'],
  'استعادة المشتريات': ['Restore purchases', 'Restaurer les achats'],
  'جارٍ استعادة مشترياتك من Google Play…': ['Restoring your purchases from Google Play…', 'Restauration de vos achats depuis Google Play…'],
  'تمت استعادة مشترياتك.': ['Your purchases were restored.', 'Vos achats ont été restaurés.'],
  'لا توجد مشتريات لاستعادتها.': ['There are no purchases to restore.', "Aucun achat à restaurer."],
  'لم يُعثر على اشتراك فعّال لاستعادته.': ['No active subscription was found to restore.', "Aucun abonnement actif à restaurer."],
  'تعذرت استعادة المشتريات. حاول مرة أخرى.': ['Could not restore purchases. Please try again.', 'Impossible de restaurer les achats. Réessayez.'],
  'Google Play Billing غير متاح على هذا الجهاز. ثبّت التطبيق من Google Play.': ['Google Play Billing is not available on this device. Install the app from Google Play.', "Google Play Billing n'est pas disponible sur cet appareil. Installez l'application depuis Google Play."],
  'هذا المنتج غير متاح في Google Play حالياً.': ['This product is not available on Google Play right now.', "Ce produit n'est pas disponible sur Google Play pour le moment."],
  'هذا المنتج غير مرتبط بمنتج Google Play بعد.': ['This item is not linked to a Google Play product yet.', "Cet article n'est pas encore lié à un produit Google Play."],
  'تعذر تجهيز الشراء. حدّث الصفحة وحاول مرة أخرى.': ['Could not prepare the purchase. Refresh and try again.', "Impossible de préparer l'achat. Actualisez et réessayez."],
  'تعذر تحميل المتجر. تحقق من الاتصال وحاول مرة أخرى.': ['Could not load the shop. Check your connection and try again.', 'Impossible de charger la boutique. Vérifiez votre connexion et réessayez.'],
  'الشراء عبر Google Play غير متاح مؤقتاً. حاول لاحقاً.': ['Buying with Google Play is temporarily unavailable. Try again later.', "L'achat via Google Play est temporairement indisponible. Réessayez plus tard."],
  'عملية الدفع قيد المعالجة في Google Play. ستُضاف عند اكتمالها.': ['The payment is being processed by Google Play. It will be added once it completes.', 'Le paiement est en cours de traitement par Google Play. Il sera ajouté une fois terminé.'],
  'هذه العملية مسجّلة في حسابك مسبقاً.': ['This purchase is already recorded on your account.', 'Cet achat est déjà enregistré sur votre compte.'],
  'رفض الخادم عملية الشراء هذه.': ['The server refused this purchase.', 'Le serveur a refusé cet achat.'],
  'لم يؤكد الخادم عملية الشراء بعد. لا تُعد الشراء؛ ستُستكمل تلقائياً عند فتح المتجر مجدداً.': ["The server has not confirmed the purchase yet. Don't buy again: it will complete automatically the next time you open the shop.", "Le serveur n'a pas encore confirmé l'achat. Ne rachetez pas : il sera finalisé automatiquement à la prochaine ouverture de la boutique."],
  'كل عملية شراء يتحقق منها خادم TIKBOZ لدى Google Play قبل إضافة النقاط أو تفعيل VIP. النقاط المشتراة منفصلة عن المكافآت المجانية.': ['Every purchase is verified by the TIKBOZ server with Google Play before points are added or VIP is activated. Purchased points are kept apart from free rewards.', "Chaque achat est vérifié par le serveur TIKBOZ auprès de Google Play avant l'ajout des points ou l'activation du VIP. Les points achetés sont séparés des récompenses gratuites."],
  'اشتراك يتجدد تلقائياً عبر Google Play ويمكنك إلغاؤه في أي وقت من متجر Google Play.': ['An auto-renewing Google Play subscription; you can cancel it at any time in the Google Play Store.', "Abonnement à renouvellement automatique via Google Play ; vous pouvez l'annuler à tout moment depuis le Google Play Store."],
  'يتجدد تلقائياً عبر Google Play. يمكنك إلغاء التجديد من متجر Google Play.': ['Renews automatically with Google Play. You can turn off renewal in the Google Play Store.', 'Se renouvelle automatiquement via Google Play. Vous pouvez arrêter le renouvellement dans le Google Play Store.'],
  'التجديد التلقائي متوقف. يبقى VIP فعّالاً حتى تاريخ الانتهاء.': ['Auto-renewal is off. VIP stays active until the end date.', "Le renouvellement automatique est désactivé. Le VIP reste actif jusqu'à la date de fin."],
  'اشتراكك الحالي مجاني ولا يتطلب أي دفع. يمكنك الاشتراك المدفوع بعد انتهائه.': ['Your current VIP is free and needs no payment. You can take a paid subscription after it ends.', "Votre VIP actuel est gratuit et ne demande aucun paiement. Vous pourrez prendre un abonnement payant après sa fin."],
  'اشترِ النقاط واشتراكات VIP عبر Google Play.': ['Buy points and VIP subscriptions with Google Play.', 'Achetez des points et des abonnements VIP via Google Play.'],
  // where the VIP comes from
  'اشتراك مدفوع عبر Google Play': ['Paid subscription on Google Play', 'Abonnement payé via Google Play'],
  'جائزة من عجلة الحظ': ['Prize from the lucky wheel', 'Prix de la roue de la chance'],
  'جائزة من عجلة الإحالات': ['Prize from the referral wheel', 'Prix de la roue des parrainages'],
  'منحة من فريق TIKBOZ': ['Granted by the TIKBOZ team', "Offert par l'équipe TIKBOZ"],
  'اشتراك سابق': ['Earlier subscription', 'Abonnement antérieur'],
  'اشتراك VIP': ['VIP subscription', 'Abonnement VIP'],
  // wheels: published rules, no odds
  'قواعد السحب العادل': ['Fair draw rules', 'Règles du tirage équitable'],
  'الجوائز الممكنة': ['Possible prizes', 'Prix possibles'],
  'تُحدَّد الجائزة على خادم TIKBOZ فقط بسحب عشوائي آمن وفق احتمالات ثابتة يضبطها فريق TIKBOZ، وهي متطابقة لكل المشاركين في الفئة نفسها، ولا يمكن للتطبيق أو للمستخدم التأثير فيها. تُسجَّل كل نتيجة في سجل غير قابل للتعديل. الجوائز المحدودة الكمية تُسحب من السحب عند نفادها. تُحتسب الإحالة فقط عند تسجيل صديق جديد على جهاز مختلف وتأكيد بريده واستيفائه الشروط؛ الحسابات المكررة أو الوهمية تُلغى.': [
    'The prize is decided only on the TIKBOZ server by a secure random draw with fixed odds set by the TIKBOZ team, identical for every participant in the same group; neither the app nor the user can influence it. Every result is recorded in a log that cannot be edited. Limited-quantity prizes leave the draw when they run out. A referral counts only when a new friend signs up on a different device, confirms their e-mail and meets the conditions; duplicate or fake accounts are cancelled.',
    "Le prix est déterminé uniquement sur le serveur TIKBOZ par un tirage aléatoire sécurisé selon des probabilités fixes définies par l'équipe TIKBOZ, identiques pour tous les participants d'une même catégorie ; ni l'application ni l'utilisateur ne peuvent l'influencer. Chaque résultat est consigné dans un registre non modifiable. Les prix en quantité limitée sortent du tirage une fois épuisés. Un parrainage compte uniquement lorsqu'un nouvel ami s'inscrit sur un autre appareil, confirme son e-mail et remplit les conditions ; les comptes en double ou fictifs sont annulés.",
  ],
  // referrals
  'سجل مكافآت الإحالة': ['Referral rewards history', 'Historique des récompenses de parrainage'],
  'مكافأة إحالة مؤهلة': ['Qualified referral reward', 'Récompense de parrainage validé'],
  'مكافأة الانضمام بدعوة': ['Invited sign-up reward', "Récompense d'inscription par invitation"],
  'مكافأة مرحلة الإحالات': ['Referral milestone reward', 'Récompense de palier de parrainage'],
  'لا توجد مكافآت إحالة بعد. ادعُ أصدقاءك لتبدأ.': ['No referral rewards yet. Invite your friends to start.', 'Pas encore de récompense de parrainage. Invitez vos amis pour commencer.'],
  'سُجّل الحساب من نفس جهازك': ['The account was created on your own device', 'Le compte a été créé sur votre propre appareil'],
  'الجهاز مستخدم مسبقاً لحساب آخر': ['The device was already used by another account', "L'appareil était déjà utilisé par un autre compte"],
  'سُجّل من نفس شبكتك': ['Created from your own network', 'Créé depuis votre propre réseau'],
  'حسابك غير متاح للإحالات': ['Your account cannot receive referrals', 'Votre compte ne peut pas recevoir de parrainages'],
  // Google sign-up with an invite code
  'حساب جديد؟ لديّ كود دعوة': ['New account? I have an invite code', "Nouveau compte ? J'ai un code d'invitation"],
  'كود الدعوة (اختياري)': ['Invite code (optional)', "Code d'invitation (facultatif)"],
  'يُحتسب عند إنشاء حساب جديد بحساب Google فقط.': ['Only counts when a new account is created with Google.', "Compte uniquement lors de la création d'un nouveau compte avec Google."],
};

final List<TrRule> kTrRulesV18 = <TrRule>[
  TrRule(RegExp(r'^ينتهي في (\d{2}/\d{2}/\d{4}) • متبقٍ (\d+) يوم$'), 'Ends on {1} • {2} days left', 'Se termine le {1} • {2} jours restants'),
  TrRule(RegExp(r'^(\d+) يوم • \+(\d+) نقطة لكل مهمة$'), '{1} days • +{2} points per task', '{1} jours • +{2} points par tâche'),
  TrRule(RegExp(r'^عجلة الإحالات • (\d{2}/\d{2}/\d{4})$'), 'Referral wheel • {1}', 'Roue des parrainages • {1}'),
  TrRule(RegExp(r'^تمت إضافة (\d+) نقطة إلى رصيدك\.$'), '{1} points were added to your balance.', '{1} points ont été ajoutés à votre solde.'),
];
