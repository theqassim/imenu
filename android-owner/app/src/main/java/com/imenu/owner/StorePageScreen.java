package com.imenu.owner;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.text.InputType;
import android.view.Gravity;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;

import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** The venue's link page: name, colours, greeting, and the QR customers scan. */
final class StorePageScreen extends Screen {
    private LinearLayout bodyBox;
    private JSONObject venue;

    StorePageScreen(MainActivity host) {
        super(host);
    }

    @Override
    void build() {
        header("صفحة المتجر", "store");
        bodyBox = new LinearLayout(ui.host());
        bodyBox.setOrientation(LinearLayout.VERTICAL);
        body.addView(bodyBox, ui.spaced(ui.matchWrap(), 16));
        loadVenue(restaurant -> {
            venue = restaurant;
            render();
        }, message -> {
            bodyBox.removeAllViews();
            bodyBox.addView(ui.banner(message), ui.matchWrap());
        });
    }

    private void render() {
        bodyBox.removeAllViews();
        JSONObject page = venue == null ? null : venue.optJSONObject("storePage");
        String slug = venue == null ? "" : venue.optString("slug", "");
        String storeUrl = "https://www.imenueg.com/store/" + slug;

        LinearLayout qrCard = ui.card();
        qrCard.setGravity(Gravity.CENTER_HORIZONTAL);
        qrCard.addView(ui.text("كود QR لصفحة المتجر", 15, Ui.INK, true), ui.matchWrap());
        qrCard.addView(ui.text("اطبعه وحطه في المحل، أي زبون يمسحه يدخل صفحتك", 12, Ui.MUTED, false),
                ui.spaced(ui.matchWrap(), 4));
        ImageView qr = new ImageView(ui.host());
        LinearLayout.LayoutParams qrParams = new LinearLayout.LayoutParams(ui.dp(220), ui.dp(220));
        qrParams.topMargin = ui.dp(14);
        qrCard.addView(qr, qrParams);
        loadQr(qr, storeUrl);
        qrCard.addView(ui.text(storeUrl, 11, Ui.PRIMARY, false), ui.spaced(ui.matchWrap(), 10));
        bodyBox.addView(qrCard, ui.matchWrap());

        LinearLayout form = ui.card();
        form.addView(ui.sectionTitle("بيانات الصفحة"), ui.matchWrap());

        EditText title = ui.input("اسم المتجر", InputType.TYPE_CLASS_TEXT);
        title.setText(page == null ? venue.optString("restaurantName", "") : page.optString("title", ""));
        form.addView(ui.text("الاسم الكبير", 13, Ui.MUTED, true), ui.spaced(ui.matchWrap(), 12));
        form.addView(title, ui.spaced(ui.matchWrap(), 6));

        EditText subtitle = ui.input("الاسم بالإنجليزية أو وصف صغير", InputType.TYPE_CLASS_TEXT);
        subtitle.setText(page == null ? "" : page.optString("subtitle", ""));
        form.addView(ui.text("السطر الصغير", 13, Ui.MUTED, true), ui.spaced(ui.matchWrap(), 12));
        form.addView(subtitle, ui.spaced(ui.matchWrap(), 6));

        EditText greeting = ui.input("رسالة ترحيب (اختياري)", InputType.TYPE_CLASS_TEXT);
        greeting.setText(page == null ? "" : page.optString("greeting", ""));
        form.addView(ui.text("رسالة الترحيب", 13, Ui.MUTED, true), ui.spaced(ui.matchWrap(), 12));
        form.addView(greeting, ui.spaced(ui.matchWrap(), 6));

        EditText message = ui.input("وصف إضافي (اختياري)", InputType.TYPE_CLASS_TEXT);
        message.setText(page == null ? "" : page.optString("message", ""));
        form.addView(ui.text("وصف إضافي", 13, Ui.MUTED, true), ui.spaced(ui.matchWrap(), 12));
        form.addView(message, ui.spaced(ui.matchWrap(), 6));

        EditText color = ui.input("#B78728", InputType.TYPE_CLASS_TEXT);
        String currentColor = page == null ? "" : page.optString("primaryColor", "");
        color.setText(currentColor.isEmpty() ? "#B78728" : currentColor);
        form.addView(ui.text("اللون الرئيسي (مثال #B78728)", 13, Ui.MUTED, true),
                ui.spaced(ui.matchWrap(), 12));
        form.addView(color, ui.spaced(ui.matchWrap(), 6));

        Button save = ui.button("حفظ صفحة المتجر");
        save.setOnClickListener(view -> {
            String hex = color.getText().toString().trim();
            if (!hex.matches("^#[0-9a-fA-F]{6}$")) {
                ui.toast("اكتب اللون بالشكل #B78728");
                return;
            }
            save.setEnabled(false);
            JSONObject pageBody = new JSONObject();
            JSONObject body = new JSONObject();
            try {
                pageBody.put("title", title.getText().toString().trim());
                pageBody.put("subtitle", subtitle.getText().toString().trim());
                pageBody.put("greeting", greeting.getText().toString().trim());
                pageBody.put("message", message.getText().toString().trim());
                pageBody.put("primaryColor", hex);
                body.put("storePage", pageBody);
            } catch (Exception exception) {
                save.setEnabled(true);
                return;
            }
            patchVenue(body, new Api.Result() {
                @Override
                public void ok(JSONObject response) {
                    save.setEnabled(true);
                    ui.toast("تم حفظ صفحة المتجر");
                    loadVenue(restaurant -> {
                        venue = restaurant;
                        render();
                    }, message -> { });
                }

                @Override
                public void fail(String message) {
                    save.setEnabled(true);
                    ui.toast(message);
                }
            });
        });
        form.addView(save, ui.spaced(ui.matchWrap(), 16));
        bodyBox.addView(form, ui.spaced(ui.matchWrap(), 14));
    }

    private void loadQr(ImageView target, String url) {
        String endpoint = "https://www.imenueg.com/api/v1/qr.png?data="
                + android.net.Uri.encode(url);
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(endpoint).openConnection();
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(15000);
                try (InputStream input = connection.getInputStream()) {
                    Bitmap bitmap = BitmapFactory.decodeStream(input);
                    if (bitmap != null) {
                        ui.host().runOnUiThread(() -> target.setImageBitmap(bitmap));
                    }
                }
            } catch (Exception exception) {
                ui.host().runOnUiThread(() -> ui.toast("تعذر تحميل كود QR"));
            } finally {
                if (connection != null) connection.disconnect();
            }
        }).start();
    }
}
