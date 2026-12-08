# خطة بديلة: Google Apps Script كمُشغِّل كل 5 دقائق

هذه الخطة لا تحتاج بطاقة بنكية ولا سيرفر. تعمل من حسابك في Google
(نفس حساب Firebase) وتستدعي GitHub Actions كل 5 دقائق.

## الخطوات (دقيقتان)

1. افتح <https://script.google.com> واضغط **New project**.
2. احذف المحتوى الموجود والصق الكود أدناه.
3. أنشئ توكن GitHub (Fine-grained) بصلاحية **Actions: Read and write**
   على مستودع `hzgmi/chizen-app` فقط، وضعه مكان `PASTE_TOKEN_HERE`.
4. شغّل الدالة `setup` مرة واحدة ووافق على الأذونات.
5. سجّل التوكن في خصائص السكربت ثم احذف السطر من الكود.

```js
const REPO = 'hzgmi/chizen-app';
const WORKFLOW = 'push-sender.yml';

function setup() {
  var token = 'PASTE_TOKEN_HERE';
  PropertiesService.getScriptProperties().setProperty('GITHUB_TOKEN', token);

  // حذف أي مؤقتات قديمة ثم إنشاء مؤقت كل 5 دقائق
  ScriptApp.getProjectTriggers().forEach(function (t) {
    ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
  tick();
}

function tick() {
  var token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('ضع التوكن أولاً');

  var res = UrlFetchApp.fetch(
    'https://api.github.com/repos/' + REPO + '/actions/workflows/' + WORKFLOW + '/dispatches',
    {
      method: 'post',
      contentType: 'application/json',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json'
      },
      payload: JSON.stringify({ ref: 'main' }),
      muteHttpExceptions: true
    }
  );
  Logger.log('dispatch status: ' + res.getResponseCode());
}
```

> ملاحظة أمنية: لا تشارك التوكن مع أي شخص. صلاحية Actions فقط على هذا
> المستودع كافية. يمكنك إلغاء التوكن في أي وقت من إعدادات GitHub.
