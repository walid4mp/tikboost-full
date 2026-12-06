// Translations added with v1.5.0 (e-mail verification, password change, account deletion,
// both wheels, leaderboard) and the Arabic messages the server returns for the new error codes.
// Kept apart from the generated `translations.dart`; `tr()` reads both tables.
// ignore_for_file: prefer_single_quotes
import 'i18n.dart';

/// Arabic -> [English, French].
const Map<String, List<String>> kTrExtra = <String, List<String>>{
  // ---- e-mail verification
  'تأكيد البريد الإلكتروني': ['Confirm your e-mail', 'Confirmer votre e-mail'],
  'أدخل الرمز المرسل إلى بريدك': ['Enter the code sent to your e-mail', 'Saisissez le code envoyé à votre e-mail'],
  'أرسلنا رمزاً من 6 أرقام إلى:': ['We sent a 6-digit code to:', 'Nous avons envoyé un code à 6 chiffres à :'],
  'المرسل: TIKBOZ Security (security@whsto.com)': ['Sender: TIKBOZ Security (security@whsto.com)', 'Expéditeur : TIKBOZ Security (security@whsto.com)'],
  'الرمز يتكون من 6 أرقام.': ['The code has 6 digits.', 'Le code comporte 6 chiffres.'],
  'تم تأكيد بريدك الإلكتروني': ['Your e-mail is confirmed', 'Votre e-mail est confirmé'],
  'تعذر التحقق من الرمز. حاول مرة أخرى.': ['Couldn\'t check the code. Please try again.', 'Impossible de vérifier le code. Réessayez.'],
  'أرسلنا رمزاً جديداً. الرمز السابق لم يعد صالحاً.': ['We sent a new code. The previous code no longer works.', 'Nous avons envoyé un nouveau code. L\'ancien code n\'est plus valable.'],
  'تعذر إرسال الرمز الآن. حاول بعد قليل.': ['Couldn\'t send the code right now. Try again shortly.', 'Impossible d\'envoyer le code pour le moment. Réessayez dans un instant.'],
  'إعادة إرسال الرمز': ['Resend the code', 'Renvoyer le code'],
  'لم يصلك الرمز؟ تحقق من مجلد الرسائل غير المرغوب فيها (Spam). الرمز صالح لمدة محدودة، وكل رمز جديد يلغي السابق.': [
    'No code? Check your Spam folder. The code is valid for a limited time, and each new code cancels the previous one.',
    'Pas de code ? Vérifiez vos courriers indésirables (Spam). Le code est valable pour une durée limitée et chaque nouveau code annule le précédent.'
  ],
  'تغيير البريد الإلكتروني': ['Use another e-mail', 'Utiliser un autre e-mail'],
  'سجّل الدخول ببريدك وكلمة المرور، وسنرسل لك رمز التأكيد.': ['Sign in with your e-mail and password and we\'ll send you the confirmation code.', 'Connectez-vous avec votre e-mail et votre mot de passe, nous vous enverrons le code de confirmation.'],
  'أكمل الاسم والبريد الإلكتروني وكلمة المرور.': ['Fill in your name, e-mail and password.', 'Renseignez votre nom, votre e-mail et votre mot de passe.'],
  'تحصل على 5000 نقطة ترحيبية بعد تأكيد بريدك الإلكتروني.': ['You get 5000 welcome points once your e-mail is confirmed.', 'Vous recevez 5000 points de bienvenue une fois votre e-mail confirmé.'],

  // ---- password
  'تغيير كلمة المرور': ['Change password', 'Changer le mot de passe'],
  'سيتم تسجيل خروجك من كل الأجهزة بعد التغيير': ['You\'ll be signed out of every device after the change', 'Vous serez déconnecté de tous les appareils après le changement'],
  'أدخل كلمة المرور الحالية.': ['Enter your current password.', 'Saisissez votre mot de passe actuel.'],
  'كلمة المرور يجب أن تكون 8-64 حرفاً.': ['The password must be 8–64 characters.', 'Le mot de passe doit contenir 8 à 64 caractères.'],
  'كلمتا المرور غير متطابقتين.': ['The passwords don\'t match.', 'Les mots de passe ne correspondent pas.'],
  'كلمة المرور الجديدة يجب أن تختلف عن الحالية.': ['The new password must be different from the current one.', 'Le nouveau mot de passe doit être différent de l\'actuel.'],
  'تم تغيير كلمة المرور': ['Password changed', 'Mot de passe modifié'],
  'حفاظاً على أمان حسابك أنهينا كل الجلسات على كل الأجهزة. سجّل الدخول بكلمة المرور الجديدة.': [
    'To keep your account safe we ended every session on every device. Sign in with your new password.',
    'Pour protéger votre compte, nous avons fermé toutes les sessions sur tous les appareils. Connectez-vous avec le nouveau mot de passe.'
  ],
  'تعذر تغيير كلمة المرور الآن. حاول مرة أخرى.': ['Couldn\'t change the password right now. Please try again.', 'Impossible de changer le mot de passe pour le moment. Réessayez.'],
  'بعد التغيير سيتم تسجيل خروجك من كل الأجهزة، بما فيها هذا الهاتف.': ['After the change you\'ll be signed out of every device, including this phone.', 'Après le changement, vous serez déconnecté de tous les appareils, y compris ce téléphone.'],
  'كلمة المرور الحالية': ['Current password', 'Mot de passe actuel'],
  'كلمة المرور الجديدة (8 أحرف على الأقل)': ['New password (at least 8 characters)', 'Nouveau mot de passe (8 caractères minimum)'],
  'تأكيد كلمة المرور الجديدة': ['Confirm the new password', 'Confirmer le nouveau mot de passe'],
  'حفظ كلمة المرور الجديدة': ['Save the new password', 'Enregistrer le nouveau mot de passe'],

  // ---- account deletion
  'حذف الحساب نهائياً': ['Delete account permanently', 'Supprimer le compte définitivement'],
  'حذف حسابك وبياناتك الشخصية بعد تأكيد هويتك': ['Delete your account and personal data after confirming it\'s you', 'Supprimer votre compte et vos données personnelles après vérification de votre identité'],
  'ماذا يحدث عند حذف الحساب؟': ['What happens when you delete your account?', 'Que se passe-t-il quand vous supprimez votre compte ?'],
  'تُحذف بياناتك الشخصية: الاسم والبريد الإلكتروني والصورة وحساباتك المرتبطة.': ['Your personal data is erased: name, e-mail, photo and linked accounts.', 'Vos données personnelles sont effacées : nom, e-mail, photo et comptes liés.'],
  'تفقد نقاطك وحملاتك ولفّاتك ودعواتك، ولا يمكن استرجاعها.': ['You lose your points, campaigns, spins and invites, and they can\'t be recovered.', 'Vous perdez vos points, campagnes, tours et invitations, sans possibilité de les récupérer.'],
  'تُسجَّل خارج كل الأجهزة فوراً، ويصبح بريدك متاحاً لتسجيل جديد.': ['You\'re signed out of every device immediately, and your e-mail can be used for a new sign-up.', 'Vous êtes déconnecté de tous les appareils immédiatement et votre e-mail peut servir à une nouvelle inscription.'],
  'تُحفظ سجلات العمليات (النقاط والمدفوعات) مجهولة الهوية، دون أي بيانات تعرّف بك.': ['Transaction records (points and payments) are kept anonymous, with nothing that identifies you.', 'Les historiques d\'opérations (points et paiements) sont conservés anonymisés, sans rien qui vous identifie.'],
  'سنرسل رمز تأكيد إلى بريد حسابك.': ['We\'ll send a confirmation code to your account e-mail.', 'Nous enverrons un code de confirmation à l\'e-mail de votre compte.'],
  'إرسال رمز التأكيد إلى بريدي': ['Send the confirmation code to my e-mail', 'Envoyer le code de confirmation à mon e-mail'],
  'تعذر إرسال رمز التأكيد الآن. حاول بعد قليل.': ['Couldn\'t send the confirmation code right now. Try again shortly.', 'Impossible d\'envoyer le code de confirmation pour le moment. Réessayez dans un instant.'],
  'أدخل الرمز الذي وصلك بالبريد الإلكتروني.': ['Enter the code you received by e-mail.', 'Saisissez le code reçu par e-mail.'],
  'أدخل كلمة المرور لتأكيد هويتك.': ['Enter your password to confirm it\'s you.', 'Saisissez votre mot de passe pour confirmer votre identité.'],
  'أكّد أنك تفهم أن الحذف نهائي.': ['Confirm that you understand the deletion is permanent.', 'Confirmez que vous comprenez que la suppression est définitive.'],
  'أفهم أن الحذف نهائي ولا يمكن التراجع عنه.': ['I understand the deletion is permanent and can\'t be undone.', 'Je comprends que la suppression est définitive et irréversible.'],
  'حذف الحساب نهائياً؟': ['Delete the account permanently?', 'Supprimer le compte définitivement ?'],
  'لا يمكن التراجع عن هذه العملية.': ['This can\'t be undone.', 'Cette action est irréversible.'],
  'حذف نهائي': ['Delete permanently', 'Supprimer définitivement'],
  'حذف حسابي نهائياً': ['Delete my account permanently', 'Supprimer mon compte définitivement'],
  'إرسال رمز جديد': ['Send a new code', 'Envoyer un nouveau code'],
  'تم حذف حسابك وبياناتك الشخصية نهائياً.': ['Your account and personal data were permanently deleted.', 'Votre compte et vos données personnelles ont été supprimés définitivement.'],
  'تعذر حذف الحساب الآن. حاول مرة أخرى.': ['Couldn\'t delete the account right now. Please try again.', 'Impossible de supprimer le compte pour le moment. Réessayez.'],

  // ---- referral wheel + leaderboard
  'عجلة الإحالة': ['Referral wheel', 'Roue de parrainage'],
  'حوّل دعواتك المؤهلة إلى لفّات وجوائز': ['Turn your qualified invites into spins and prizes', 'Transformez vos invitations validées en tours et en cadeaux'],
  'المتصدرون': ['Leaderboard', 'Classement'],
  'ترتيب أكثر المستخدمين دعوةً في المسابقة الحالية': ['Top inviters of the current contest', 'Meilleurs parrains du concours en cours'],
  'مفتوحة الآن': ['Open now', 'Ouverte'],
  'مغلقة حالياً': ['Closed for now', 'Fermée pour le moment'],
  'لم تبدأ بعد': ['Not started yet', 'Pas encore commencé'],
  'انتهت الفعالية': ['Event over', 'Événement terminé'],
  'متوقفة حالياً': ['Paused', 'En pause'],
  'تُغلق بعد': ['Closes in', 'Ferme dans'],
  'الفتح القادم بعد': ['Opens in', 'Ouvre dans'],
  'المتاح التالي بعد': ['Next spin in', 'Prochain tour dans'],
  'يوم': ['d', 'j'],
  'تعذر تحميل عجلة الإحالة. حاول مرة أخرى.': ['Couldn\'t load the referral wheel. Please try again.', 'Impossible de charger la roue de parrainage. Réessayez.'],
  'تعذرت المشاركة الآن. حاول مرة أخرى.': ['Couldn\'t take part right now. Please try again.', 'Participation impossible pour le moment. Réessayez.'],
  'عجلة الإحالة متوقفة حالياً.': ['The referral wheel is paused.', 'La roue de parrainage est en pause.'],
  'انتهت فعالية عجلة الإحالة.': ['The referral wheel event is over.', 'L\'événement de la roue de parrainage est terminé.'],
  'العجلة مغلقة الآن. تُفتح في الموعد القادم.': ['The wheel is closed. It opens at the next scheduled time.', 'La roue est fermée. Elle ouvre au prochain créneau.'],
  'اجمع دعوات مؤهلة كافية للمشاركة.': ['Collect enough qualified invites to take part.', 'Réunissez assez d\'invitations validées pour participer.'],
  'دعواتك': ['Your invites', 'Vos invitations'],
  'إجمالي الدعوات المؤهلة': ['Total qualified invites', 'Total des invitations validées'],
  'المستهلكة': ['Used', 'Utilisées'],
  'المتاحة': ['Available', 'Disponibles'],
  'المطلوبة لكل لفة': ['Needed per spin', 'Requises par tour'],
  'بانتظار التأكيد': ['Awaiting confirmation', 'En attente de confirmation'],
  'عدد لفّاتك': ['Your spins', 'Vos tours'],
  'لديك دعوات كافية للمشاركة': ['You have enough invites to take part', 'Vous avez assez d\'invitations pour participer'],
  'لف عجلة الإحالة': ['Spin the referral wheel', 'Tourner la roue de parrainage'],
  'الجوائز ونسبة الفوز': ['Prizes and odds', 'Lots et chances de gain'],
  'جوائزك السابقة': ['Your past prizes', 'Vos lots précédents'],
  'تُحتسب الدعوة عندما يسجّل صديقك ويؤكد بريده الإلكتروني ويستوفي شروط المسابقة. الدعوات المكررة أو الذاتية لا تُحتسب.': [
    'An invite counts once your friend signs up, confirms their e-mail and meets the contest conditions. Duplicate or self-invites don\'t count.',
    'Une invitation compte quand votre ami s\'inscrit, confirme son e-mail et remplit les conditions du concours. Les doublons et les auto-invitations ne comptent pas.'
  ],
  '🏆 المتصدرون في الدعوات': ['🏆 Top inviters', '🏆 Meilleurs parrains'],
  'لوحة المتصدرين تظهر للمشاركين في المسابقة فقط.': ['The leaderboard is shown to contest participants only.', 'Le classement est visible uniquement par les participants au concours.'],
  'لا توجد دعوات مؤهلة في هذه المسابقة بعد. كن الأول!': ['No qualified invites in this contest yet. Be the first!', 'Aucune invitation validée dans ce concours pour l\'instant. Soyez le premier !'],
  'تعذر تحميل المتصدرين. حاول مرة أخرى.': ['Couldn\'t load the leaderboard. Please try again.', 'Impossible de charger le classement. Réessayez.'],

  // ---- main wheel status
  'عجلة الحظ متوقفة حالياً.': ['The lucky wheel is paused.', 'La roue de la chance est en pause.'],
  'انتهت فعالية العجلة.': ['The wheel event is over.', 'L\'événement de la roue est terminé.'],
  'لم تبدأ فعالية العجلة بعد.': ['The wheel event hasn\'t started yet.', 'L\'événement de la roue n\'a pas encore commencé.'],
  'استخدمت لفّاتك لهذه الفترة.': ['You\'ve used your spins for this period.', 'Vous avez utilisé vos tours pour cette période.'],

  // ---- client-side messages
  'انتهت جلستك لأن كلمة المرور تغيّرت أو حُذف الحساب. سجّل الدخول من جديد.': ['Your session ended because the password was changed or the account was deleted. Please sign in again.', 'Votre session a pris fin car le mot de passe a changé ou le compte a été supprimé. Reconnectez-vous.'],
  'البريد الإلكتروني غير صالح.': ['The e-mail address is invalid.', 'L\'adresse e-mail est invalide.'],
  'تعذر التحقق من هوية تثبيت التطبيق. حدّث التطبيق وحاول مجدداً.': ['Couldn\'t verify this app installation. Update the app and try again.', 'Impossible de vérifier cette installation de l\'application. Mettez-la à jour et réessayez.'],
  'تعذر الاتصال بالخادم. تحقق من الإنترنت وحاول مجدداً.': ['Couldn\'t reach the server. Check your internet connection and try again.', 'Impossible de joindre le serveur. Vérifiez votre connexion et réessayez.'],

  // ---- messages sent by the server (Arabic) for the new error codes
  'يجب تأكيد بريدك الإلكتروني أولاً. أرسلنا لك رمزاً جديداً.': ['Please confirm your e-mail first. We sent you a new code.', 'Confirmez d\'abord votre e-mail. Nous vous avons envoyé un nouveau code.'],
  'البريد مؤكد بالفعل. سجّل الدخول.': ['This e-mail is already confirmed. Please sign in.', 'Cet e-mail est déjà confirmé. Connectez-vous.'],
  'الرمز غير صحيح.': ['Wrong code.', 'Code incorrect.'],
  'الرمز مستخدم بالفعل.': ['This code was already used.', 'Ce code a déjà été utilisé.'],
  'انتهت صلاحية الرمز. اطلب رمزاً جديداً.': ['The code expired. Ask for a new one.', 'Le code a expiré. Demandez-en un nouveau.'],
  'تم قفل الرمز بعد محاولات خاطئة كثيرة. اطلب رمزاً جديداً.': ['The code was locked after too many wrong attempts. Ask for a new one.', 'Le code a été bloqué après trop d\'essais incorrects. Demandez-en un nouveau.'],
  'تجاوزت الحد المسموح لإرسال الرموز. حاول لاحقاً.': ['You\'ve reached the limit of codes sent. Try again later.', 'Vous avez atteint la limite d\'envoi de codes. Réessayez plus tard.'],
  'تعذر إرسال البريد الإلكتروني الآن. حاول بعد قليل.': ['Couldn\'t send the e-mail right now. Try again shortly.', 'Impossible d\'envoyer l\'e-mail pour le moment. Réessayez dans un instant.'],
  'حدّث تطبيق TIKBOZ إلى آخر إصدار من Google Play لإنشاء حساب جديد: أصبح تأكيد البريد الإلكتروني إلزامياً.': [
    'Update TIKBOZ to the latest version from Google Play to create an account: e-mail confirmation is now required.',
    'Mettez TIKBOZ à jour depuis Google Play pour créer un compte : la confirmation de l\'e-mail est désormais obligatoire.'
  ],
  'كلمة المرور الحالية غير صحيحة.': ['The current password is wrong.', 'Le mot de passe actuel est incorrect.'],
  'كلمة المرور غير صحيحة.': ['Wrong password.', 'Mot de passe incorrect.'],
  'كلمة المرور الجديدة يجب أن تكون 8-64 حرفاً.': ['The new password must be 8–64 characters.', 'Le nouveau mot de passe doit contenir 8 à 64 caractères.'],
  'لا يمكن حذف حساب إداري من التطبيق. تواصل مع المالك.': ['An admin account can\'t be deleted from the app. Contact the owner.', 'Un compte administrateur ne peut pas être supprimé depuis l\'application. Contactez le propriétaire.'],
  'لا يمكن حذف حساب إداري من التطبيق.': ['An admin account can\'t be deleted from the app.', 'Un compte administrateur ne peut pas être supprimé depuis l\'application.'],
  'لقد استخدمت جميع تدويراتك المسموحة.': ['You\'ve used all your allowed spins.', 'Vous avez utilisé tous vos tours autorisés.'],
  'وصلت إلى الحد الأقصى لمرات اللعب.': ['You\'ve reached the maximum number of plays.', 'Vous avez atteint le nombre maximum de parties.'],
  'لا توجد تدويرات إضافية متاحة حالياً.': ['No extra spins available right now.', 'Aucun tour supplémentaire disponible pour le moment.'],
  'لا توجد جوائز مفعّلة للعجلة.': ['The wheel has no active prizes.', 'La roue n\'a aucun lot actif.'],
  'لا توجد جوائز مفعّلة لعجلة الإحالة.': ['The referral wheel has no active prizes.', 'La roue de parrainage n\'a aucun lot actif.'],
  'عجلة الإحالة مغلقة الآن.': ['The referral wheel is closed right now.', 'La roue de parrainage est fermée pour le moment.'],
  'استخدمت مشاركتك في هذه الجولة.': ['You\'ve used your entry for this round.', 'Vous avez utilisé votre participation pour ce tour.'],
  'requestId مستخدم من حساب آخر.': ['This request id belongs to another account.', 'Cet identifiant de requête appartient à un autre compte.'],
  'requestId مطلوب (8-64 حرفاً).': ['Update the app to spin (request id missing).', 'Mettez l\'application à jour pour tourner la roue (identifiant manquant).'],
};

final List<TrRule> kTrRulesExtra = <TrRule>[
  TrRule(RegExp(r'^تم تأكيد بريدك الإلكتروني وحصلت على (\d+) نقطة ترحيبية$'), 'E-mail confirmed — you received {1} welcome points', 'E-mail confirmé — vous avez reçu {1} points de bienvenue'),
  TrRule(RegExp(r'^إعادة إرسال الرمز بعد (\d+:\d+)$'), 'Resend the code in {1}', 'Renvoyer le code dans {1}'),
  TrRule(RegExp(r'^سنرسل رمز تأكيد إلى: (.+)$'), 'We\'ll send a confirmation code to: {1}', 'Nous enverrons un code de confirmation à : {1}'),
  TrRule(RegExp(r'^تحتاج (\d+) دعوة مؤهلة إضافية للّفة التالية$'), 'You need {1} more qualified invites for the next spin', 'Il vous faut {1} invitations validées de plus pour le prochain tour'),
  TrRule(RegExp(r'^ترتيبك: (\d+) — دعواتك المؤهلة: (\d+)$'), 'Your rank: {1} — your qualified invites: {2}', 'Votre rang : {1} — vos invitations validées : {2}'),
  TrRule(RegExp(r'^(.+) \(أنت\)$'), '{1} (you)', '{1} (vous)'),
  // server messages with numbers
  TrRule(RegExp(r'^الرمز غير صحيح\. المحاولات المتبقية: (\d+)$'), 'Wrong code. Attempts left: {1}', 'Code incorrect. Essais restants : {1}'),
  TrRule(RegExp(r'^انتظر (\d+) ثانية قبل طلب رمز جديد\.$'), 'Wait {1} seconds before asking for a new code.', 'Attendez {1} secondes avant de demander un nouveau code.'),
  TrRule(RegExp(r'^تحتاج (\d+) دعوة مؤهلة للمشاركة\. المتاح لديك: (\d+)\.$'), 'You need {1} qualified invites to take part. You have {2}.', 'Il vous faut {1} invitations validées pour participer. Vous en avez {2}.'),
];
