/* ═══════════════════════════════════════════════════════════════
   CHIZEN AI — إعدادات مزوّد الذكاء الاصطناعي التوليدي
   ───────────────────────────────────────────────────────────────
   لا يُخزَّن المفتاح داخل كود الموقع (حتى لا يُرفع إلى GitHub).
   يقرأ الموقع المفتاح وقت التشغيل من مستند Firestore:
       config/ai   →  { geminiKey, geminiModel }
   (قراءة عامة مسموحة في قواعد Firestore، والكتابة للسوبر أدمن فقط)

   بديل أكثر أماناً لاحقاً: Cloudflare Worker يحتفظ بالمفتاح على
   السيرفر، ضع رابطه في geminiProxyUrl.
   ═══════════════════════════════════════════════════════════════ */
window.CHIZEN_AI_CONFIG = {
  // رابط الـ Worker بعد النشر (اختياري)، مثال:
  // https://chizen-ai-v2.<account>.workers.dev
  geminiProxyUrl: '',

  // مستند Firestore الذي يحمل المفتاح
  geminiKeyDoc: 'config/ai',

  // مفتاح مباشر (اتركه فارغاً — يُقرأ من Firestore)
  geminiKey: '',

  geminiModel: 'gemini-3.5-flash-lite'
};
