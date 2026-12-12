package com.cheezan.app;

import android.content.Intent;
import android.os.Bundle;

import io.flutter.embedding.android.FlutterActivity;
import io.flutter.embedding.engine.FlutterEngine;
import io.flutter.plugin.common.MethodChannel;

/**
 * شاشة فحص الإنترنت الأصلية (Flutter) — تعمل قبل فتح المتجر.
 * بعد نجاح الفحص تُفتح MainActivity (Capacitor) بنفس المتجر والبطاقات، ويُغلق هذا النشاط.
 */
public class GateActivity extends FlutterActivity {
    private static final String CHANNEL = "chizen/gate";

    @Override
    public void configureFlutterEngine(FlutterEngine flutterEngine) {
        super.configureFlutterEngine(flutterEngine);
        new MethodChannel(flutterEngine.getDartExecutor().getBinaryMessenger(), CHANNEL)
            .setMethodCallHandler((call, result) -> {
                if ("open".equals(call.method)) {
                    result.success(true);
                    openStore();
                } else {
                    result.notImplemented();
                }
            });
    }

    private void openStore() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION);
        startActivity(intent);
        overridePendingTransition(0, 0);
        finish();
    }
}
