package com.imenu.owner;

import android.net.Uri;
import android.os.Handler;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.DataOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Small HTTP client for the iMenu API: JSON and multipart, with the session token attached. */
public final class Api {
    public interface Result {
        void ok(JSONObject body);
        void fail(String message);
    }

    private final Session session;
    private final Handler main;
    private final ExecutorService executor = Executors.newFixedThreadPool(4);
    private volatile long generation;

    public Api(Session session, Handler main) {
        this.session = session;
        this.main = main;
    }

    /** Drops callbacks from requests made before a sign-out. */
    public void invalidate() {
        generation += 1;
    }

    public void get(String path, Result result) {
        send(path, "GET", null, null, result);
    }

    public void post(String path, JSONObject body, Result result) {
        send(path, "POST", body, null, result);
    }

    public void patch(String path, JSONObject body, Result result) {
        send(path, "PATCH", body, null, result);
    }

    public void delete(String path, Result result) {
        send(path, "DELETE", null, null, result);
    }

    public void multipart(String path, String method, Map<String, String> fields, Uri image, Result result) {
        run(() -> requestMultipart(session.apiBase(), path, method, session.token(), fields, image), result);
    }

    private void send(String path, String method, JSONObject body, Uri image, Result result) {
        run(() -> requestJson(session.apiBase(), path, method, session.token(), body), result);
    }

    private void run(Callable<JSONObject> work, Result result) {
        long requestGeneration = generation;
        executor.execute(() -> {
            try {
                JSONObject response = work.call();
                main.post(() -> {
                    if (requestGeneration == generation) result.ok(response);
                });
            } catch (Exception exception) {
                String message = exception.getMessage() == null
                        ? "تعذر الاتصال بالموقع" : exception.getMessage();
                main.post(() -> {
                    if (requestGeneration == generation) result.fail(message);
                });
            }
        });
    }

    JSONObject requestJson(String base, String path, String method, String auth,
                           JSONObject body) throws Exception {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(base + path).openConnection();
            connection.setRequestMethod(method);
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(20000);
            connection.setRequestProperty("Accept", "application/json");
            if (auth != null && !auth.isEmpty()) {
                connection.setRequestProperty("Authorization", "Bearer " + auth);
            }
            if (body != null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                try (DataOutputStream output = new DataOutputStream(connection.getOutputStream())) {
                    output.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            return readJsonResponse(connection);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private JSONObject requestMultipart(String base, String path, String method, String auth,
                                        Map<String, String> fields, Uri image) throws Exception {
        HttpURLConnection connection = null;
        String boundary = "iMenu-" + UUID.randomUUID();
        try {
            connection = (HttpURLConnection) new URL(base + path).openConnection();
            connection.setRequestMethod(method);
            connection.setConnectTimeout(30000);
            connection.setReadTimeout(60000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
            if (auth != null && !auth.isEmpty()) {
                connection.setRequestProperty("Authorization", "Bearer " + auth);
            }
            try (DataOutputStream output = new DataOutputStream(connection.getOutputStream())) {
                for (Map.Entry<String, String> field : fields.entrySet()) {
                    writeFormField(output, boundary, field.getKey(), field.getValue());
                }
                if (image != null) writeImagePart(output, boundary, image);
                output.writeBytes("--" + boundary + "--\r\n");
                output.flush();
            }
            return readJsonResponse(connection);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private JSONObject readJsonResponse(HttpURLConnection connection) throws Exception {
        int status = connection.getResponseCode();
        InputStream stream = status >= 200 && status < 300
                ? connection.getInputStream() : connection.getErrorStream();
        StringBuilder text = new StringBuilder();
        if (stream != null) {
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) text.append(line);
            }
        }
        JSONObject response;
        try {
            response = text.length() == 0 ? new JSONObject() : new JSONObject(text.toString());
        } catch (Exception exception) {
            throw new Exception("رد غير مفهوم من الموقع (" + status + ")");
        }
        if (status < 200 || status >= 300) {
            String message = response.optString("message", "خطأ من الموقع");
            throw new Exception(message + " (" + status + ")");
        }
        if ("fail".equals(response.optString("status"))) {
            throw new Exception(response.optString("message", "تعذر تنفيذ الطلب"));
        }
        return response;
    }

    private void writeFormField(DataOutputStream output, String boundary,
                                String name, String value) throws Exception {
        output.writeBytes("--" + boundary + "\r\n");
        output.writeBytes("Content-Disposition: form-data; name=\"" + name + "\"\r\n");
        output.writeBytes("Content-Type: text/plain; charset=UTF-8\r\n\r\n");
        output.write(value.getBytes(StandardCharsets.UTF_8));
        output.writeBytes("\r\n");
    }

    private void writeImagePart(DataOutputStream output, String boundary, Uri uri) throws Exception {
        String mime = imageMime(uri);
        output.writeBytes("--" + boundary + "\r\n");
        output.writeBytes("Content-Disposition: form-data; name=\"image\"; filename=\"upload-image\"\r\n");
        output.writeBytes("Content-Type: " + mime + "\r\n\r\n");
        try (InputStream input = imageStream(uri)) {
            if (input == null) throw new Exception("تعذر قراءة الصورة المختارة");
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
        }
        output.writeBytes("\r\n");
    }

    private String imageMime(Uri uri) {
        String mime = resolverType(uri);
        return mime == null || !mime.startsWith("image/") ? "image/jpeg" : mime;
    }

    private String resolverType(Uri uri) {
        return appContext == null ? null : appContext.getContentResolver().getType(uri);
    }

    private InputStream imageStream(Uri uri) throws Exception {
        return appContext == null ? null : appContext.getContentResolver().openInputStream(uri);
    }

    private android.content.Context appContext;

    public void attach(android.content.Context context) {
        this.appContext = context.getApplicationContext();
    }
}
