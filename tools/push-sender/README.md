# مُشغِّل الإشعارات المجدولة — بدون أي مستمع دائم

الإرسال يتم من GitHub Actions (مجاني) عبر
`.github/workflows/push-sender.yml`:

- كل 5 دقائق (`cron: '2/5 * * * *'`) يشغّل السكربت `tools/push-sender/index.js`.
- يقرأ `push_queue` من Firestore ويرسل المستحق فقط.
- يرسل إشعارات الترحيب والعودة وتحديثات الطلب فوراً عند وصولها.
- يرسل تذكيراً واحداً للعميل غير النشط (بعد 3 أيام، وبفاصل 7 أيام).
- ينشئ إشعارات الإعلانات المجدولة في وقتها بالضبط.
- ينظّف الاشتراكات الميتة والرسائل القديمة تلقائياً.

## الأسرار المطلوبة (GitHub → Settings → Secrets and variables → Actions)

| الاسم | الوصف |
| --- | --- |
| `FIREBASE_SERVICE_ACCOUNT` | JSON حساب الخدمة `chizen-push-sender` (Base64) |
| `VAPID_PUBLIC_KEY` | المفتاح العام الجديد |
| `VAPID_PRIVATE_KEY` | المفتاح الخاص الجديد |
| `VAPID_SUBJECT` | `mailto:...` |

لا حاجة لأي جهاز يعمل دائماً، ولا Termux، ولا مستمع.

## تشغيل يدوي / تجريبي

من تبويب Actions اختر «Push Notifications Sender» ← Run workflow،
ويمكن تفعيل «تشغيل تجريبي» (dry run) لمعاينة ما سيُرسل دون إرسال.

## خطة بديلة (إن تأخّر جدول GitHub)

إذا لم يعمل الجدول لأي سبب، يمكن استخدام Google Apps Script (مجاني أيضاً)
كمُشغِّل خارجي يستدعي الـ workflow كل 5 دقائق. راجع
`apps-script-backup.md`.
