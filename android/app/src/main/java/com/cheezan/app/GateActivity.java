package com.cheezan.app;

import android.content.Intent;
import android.os.Bundle;

import io.flutter.embedding.android.FlutterActivity;
import io.flutter.embedding.engine.FlutterEngine;
import io.flutter.plugin.common.MethodChannel;

/**
 * شاشة Flutter الأصلية: فحص الإنترنت ثم قائمة المنتجات السريعة.
 * المتجر الكامل (WebView) يُفتح كطبقة أعلى، والرجوع منه يعيد إلى القائمة.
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
                    openStore(null);
                } else if ("openProduct".equals(call.method)) {
                    String id = call.argument("id");
                    result.success(true);
                    openStore(id);
                } else {
                    result.notImplemented();
                }
            });
    }

    private void openStore(String productId) {
        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION);
        if (productId != null && !productId.isEmpty()) {
            intent.putExtra(MainActivity.EXTRA_PRODUCT_ID, productId);
        }
        startActivity(intent);
        overridePendingTransition(0, 0);
        // لا نُغلق هذه الشاشة: زر الرجوع من المتجر يعيد المستخدم إلى قائمة المنتجات.
    }
}
