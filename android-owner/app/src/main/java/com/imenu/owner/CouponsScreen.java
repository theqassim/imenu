package com.imenu.owner;

import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Switch;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

/** Discount codes customers type at checkout. */
final class CouponsScreen extends Screen {
    private LinearLayout list;
    private JSONArray coupons = new JSONArray();

    CouponsScreen(MainActivity host) {
        super(host);
    }

    @Override
    void build() {
        header("الكوبونات", "more");
        list = new LinearLayout(ui.host());
        list.setOrientation(LinearLayout.VERTICAL);
        body.addView(list, ui.spaced(ui.matchWrap(), 16));
        Button add = ui.iconButton("كوبون جديد", R.drawable.ic_add);
        add.setOnClickListener(view -> showCreateDialog());
        body.addView(add, ui.spaced(ui.matchWrap(), 20));
        load();
    }

    private void load() {
        list.removeAllViews();
        list.addView(ui.text("جارٍ التحميل…", 13, Ui.MUTED, false));
        api.get("/api/v1/coupons/" + venueId(), new Api.Result() {
            @Override
            public void ok(JSONObject response) {
                JSONObject data = response.optJSONObject("data");
                JSONArray rows = data == null ? null : data.optJSONArray("coupons");
                coupons = rows == null ? new JSONArray() : rows;
                render();
            }

            @Override
            public void fail(String message) {
                list.removeAllViews();
                list.addView(ui.banner(message), ui.matchWrap());
            }
        });
    }

    private void render() {
        list.removeAllViews();
        list.addView(ui.sectionTitle("الكوبونات (" + coupons.length() + ")"), ui.matchWrap());
        if (coupons.length() == 0) {
            list.addView(ui.emptyState("مفيش كوبونات لحد دلوقتي", R.drawable.ic_link),
                    ui.spaced(ui.matchWrap(), 12));
            return;
        }
        for (int i = 0; i < coupons.length(); i += 1) {
            JSONObject coupon = coupons.optJSONObject(i);
            if (coupon == null) continue;
            list.addView(couponCard(coupon), ui.spaced(ui.matchWrap(), 12));
        }
    }

    private View couponCard(JSONObject coupon) {
        LinearLayout card = ui.card();
        LinearLayout top = new LinearLayout(ui.host());
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.addView(ui.text(coupon.optString("code", ""), 17, Ui.INK, true),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        boolean active = coupon.optBoolean("isActive", true);
        top.addView(ui.chip(active ? "شغال" : "موقوف",
                active ? Ui.SUCCESS_TINT : Ui.DANGER_TINT,
                active ? Ui.SUCCESS : Ui.DANGER), ui.wrapContent());
        card.addView(top, ui.matchWrap());

        boolean percent = "percent".equals(coupon.optString("discountType", "percent"));
        double value = coupon.optDouble("value", 0);
        String discount = percent ? Math.round(value) + "%" : Math.round(value) + " ج.م";
        int used = coupon.optInt("usedCount", 0);
        int limit = coupon.optInt("usageLimit", 0);
        card.addView(ui.text("خصم " + discount + " · استُخدم " + used + (limit > 0 ? " من " + limit : ""),
                13, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 6));
        double min = coupon.optDouble("minOrderVal", 0);
        if (min > 0) {
            card.addView(ui.text("الحد الأدنى " + Math.round(min) + " ج.م", 12, Ui.MUTED, false),
                    ui.spaced(ui.matchWrap(), 4));
        }

        LinearLayout actions = new LinearLayout(ui.host());
        Button remove = ui.smallButton("حذف", R.drawable.ic_delete);
        remove.setTextColor(Ui.DANGER);
        String id = coupon.optString("_id", "");
        remove.setOnClickListener(view -> confirmDelete(id, coupon.optString("code", ""), view));
        actions.addView(remove, ui.wrapContent());
        card.addView(actions, ui.spaced(ui.matchWrap(), 12));
        return card;
    }

    private void confirmDelete(String id, String code, View action) {
        ui.showDialog(ui.dialog()
                .setTitle("حذف الكوبون")
                .setMessage("كود " + code + " هيوقف عن الشغل. متأكد؟")
                .setNegativeButton("رجوع", null)
                .setPositiveButton("حذف", (dialog, which) -> {
                    action.setEnabled(false);
                    api.delete("/api/v1/coupons/" + id, new Api.Result() {
                        @Override
                        public void ok(JSONObject response) {
                            ui.toast("تم حذف الكوبون");
                            load();
                        }

                        @Override
                        public void fail(String message) {
                            action.setEnabled(true);
                            ui.toast(message);
                        }
                    });
                })
                .create());
    }

    private void showCreateDialog() {
        LinearLayout form = ui.dialogForm();
        EditText code = ui.input("مثال: WELCOME10", InputType.TYPE_CLASS_TEXT);
        form.addView(ui.text("الكود", 13, Ui.MUTED, true));
        form.addView(code, ui.spaced(ui.matchWrap(), 6));

        EditText value = ui.input("10", InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        form.addView(ui.text("قيمة الخصم", 13, Ui.MUTED, true), ui.spaced(ui.matchWrap(), 12));
        form.addView(value, ui.spaced(ui.matchWrap(), 6));

        LinearLayout percentRow = new LinearLayout(ui.host());
        percentRow.setGravity(Gravity.CENTER_VERTICAL);
        percentRow.addView(ui.text("نسبة مئوية (%) بدل مبلغ ثابت", 13, Ui.INK, false),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        Switch percent = new Switch(ui.host());
        percent.setChecked(true);
        percentRow.addView(percent, ui.wrapContent());
        form.addView(percentRow, ui.spaced(ui.matchWrap(), 14));

        EditText limit = ui.input("مثال: 50", InputType.TYPE_CLASS_NUMBER);
        form.addView(ui.text("أقصى عدد استخدامات (اختياري)", 13, Ui.MUTED, true),
                ui.spaced(ui.matchWrap(), 12));
        form.addView(limit, ui.spaced(ui.matchWrap(), 6));

        EditText minOrder = ui.input("مثال: 100", InputType.TYPE_CLASS_NUMBER);
        form.addView(ui.text("أقل قيمة طلب (اختياري)", 13, Ui.MUTED, true),
                ui.spaced(ui.matchWrap(), 12));
        form.addView(minOrder, ui.spaced(ui.matchWrap(), 6));

        android.app.AlertDialog dialog = ui.dialog()
                .setTitle("كوبون جديد")
                .setView(form)
                .setNegativeButton("إلغاء", null)
                .setPositiveButton("حفظ", null)
                .create();
        dialog.setOnShowListener(shown -> dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(view -> {
                    String couponCode = code.getText().toString().trim().toUpperCase(Locale.US);
                    if (couponCode.isEmpty()) {
                        ui.toast("اكتب كود الكوبون");
                        return;
                    }
                    double discountValue;
                    try {
                        discountValue = Double.parseDouble(value.getText().toString().trim());
                    } catch (NumberFormatException exception) {
                        ui.toast("اكتب قيمة خصم صحيحة");
                        return;
                    }
                    if (!(discountValue > 0)) {
                        ui.toast("قيمة الخصم لازم تكون أكبر من صفر");
                        return;
                    }
                    JSONObject body = new JSONObject();
                    try {
                        body.put("code", couponCode);
                        body.put("discountType", percent.isChecked() ? "percent" : "fixed");
                        body.put("value", discountValue);
                        body.put("isActive", true);
                        body.put("usedCount", 0);
                        body.put("usageLimit", number(limit.getText().toString()));
                        body.put("minOrderVal", number(minOrder.getText().toString()));
                    } catch (Exception exception) {
                        ui.toast("تعذر تجهيز الكوبون");
                        return;
                    }
                    dialog.dismiss();
                    api.post("/api/v1/coupons/" + venueId(), body, new Api.Result() {
                        @Override
                        public void ok(JSONObject response) {
                            ui.toast("تم إنشاء الكوبون");
                            load();
                        }

                        @Override
                        public void fail(String message) {
                            ui.toast(message);
                        }
                    });
                }));
        ui.showDialog(dialog);
    }

    private int number(String raw) {
        try {
            return (int) Double.parseDouble(raw.trim());
        } catch (Exception exception) {
            return 0;
        }
    }
}
