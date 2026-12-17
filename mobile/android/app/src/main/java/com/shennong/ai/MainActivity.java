package com.shennong.ai;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebView;

import androidx.activity.EdgeToEdge;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // 申请相机权限（拍照识药 getUserMedia 需要）
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[] { Manifest.permission.CAMERA }, 1001);
        }

        // WebView 页面运行在本地 Node 服务 (http://127.0.0.1:3001)，需允许该来源使用摄像头
        WebView webView = bridge.getWebView();
        if (webView != null) {
            webView.setWebChromeClient(new BridgeWebChromeClient(bridge) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    final String origin = request.getOrigin() != null ? request.getOrigin().toString() : "";
                    boolean localNodeOrigin = origin.startsWith("http://127.0.0.1:3001") || origin.startsWith("http://localhost:3001");
                    if (localNodeOrigin) {
                        if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                            request.grant(request.getResources());
                        } else {
                            request.deny();
                        }
                        return;
                    }
                    super.onPermissionRequest(request);
                }
            });
        }
    }
}
