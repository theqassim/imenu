package com.imenu.owner;

import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Switch;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

/** Offers on the menu, and the short notice the owner shows at the top of it. */
final class OffersScreen extends Screen {
    private LinearLayout offersBox;
    private LinearLayout noticeBox;
    private JSONObject venue;
    private JSONArray offers = new JSONArray();

    OffersScreen(MainActivity host) {
        super(host);
    }

    @Override
    void build() {
        header("العروض والتنويهات", "more");
        body.addView(ui.text("خصومات تظهر للعميل على المنيو، وتنويه قصير يظهر فوقه", 13, Ui.MUTED, false),
                ui.spaced(ui.matchWrap(), 6));

        offersBox = new LinearLayout(ui.host());
        offersBox.setOrientation(LinearLayout.VERTICAL);
        body.addView(offersBox, ui.spaced(ui.matchWrap(), 16));

        noticeBox = new LinearLayout(ui.host());
        noticeBox.setOrientation(LinearLayout.VERTICAL);
        body.addView(noticeBox, ui.spaced(ui.matchWrap(), 24));

        Button add = ui.iconButton("عرض خصم جديد", R.drawable.ic_add);
        add.setOnClickListener(view -> showOfferDialog());
        body.addView(add, ui.spaced(ui.matchWrap(), 20));

        load();
    }

    private void load() {
        loadVenue(restaurant -> {
            venue = restaurant;
            JSONArray list = restaurant.optJSONArray("offers");
            offers = list == null ? new JSONArray() : list;
            renderOffers();
            renderNotice();
        }, message -> {
            offersBox.removeAllViews();
            offersBox.addView(ui.banner(message), ui.matchWrap());
        });
    }

    private void renderOffers() {
        offersBox.removeAllViews();
        offersBox.addView(ui.sectionTitle("العروض (" + offers.length() + ")"), ui.matchWrap());
        if (offers.length() == 0) {
            offersBox.addView(ui.emptyState("مفيش عروض شغالة دلوقتي", R.drawable.ic_apps),
                    ui.spaced(ui.matchWrap(), 12));
            return;
        }
        for (int i = 0; i < offers.length(); i += 1) {
            JSONObject offer = offers.optJSONObject(i);
            if (offer == null) continue;
            offersBox.addView(offerCard(offer, i), ui.spaced(ui.matchWrap(), 12));
        }
    }

    private View offerCard(JSONObject offer, int index) {
        LinearLayout card = ui.card();
        LinearLayout top = new LinearLayout(ui.host());
        top.setGravity(Gravity.CENTER_VERTICAL);
        String title = offer.optString("title", "").trim();
        if (title.isEmpty()) title = "خصم " + Math.round(offer.optDouble("discountPercent", 0)) + "%";
        top.addView(ui.text(title, 16, Ui.INK, true),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        boolean enabled = offer.optBoolean("enabled", true);
        top.addView(ui.chip(enabled ? "شغال" : "موقوف",
                enabled ? Ui.SUCCESS_TINT : Ui.DANGER_TINT,
                enabled ? Ui.SUCCESS : Ui.DANGER), ui.wrapContent());
        card.addView(top, ui.matchWrap());

        String message = offer.optString("message", "").trim();
        if (!message.isEmpty()) card.addView(ui.text(message, 13, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 6));
        card.addView(ui.text("خصم " + Math.round(offer.optDouble("discountPercent", 0)) + "% على المنيو",
                12, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 4));

        LinearLayout actions = new LinearLayout(ui.host());
        actions.setGravity(Gravity.CENTER_VERTICAL);
        Button toggle = ui.smallButton(enabled ? "إيقاف" : "تشغيل", R.drawable.ic_refresh);
        toggle.setOnClickListener(view -> toggleOffer(index, !enabled, view));
        actions.addView(toggle, ui.wrapContent());
        Button remove = ui.smallButton("حذف", R.drawable.ic_delete);
        remove.setTextColor(Ui.DANGER);
        final String offerTitle = title;
        remove.setOnClickListener(view -> confirmDelete(index, offerTitle, view));
        actions.addView(remove, ui.spaced(ui.wrapContent(), 0));
        card.addView(actions, ui.spaced(ui.matchWrap(), 12));
        return card;
    }

    private void toggleOffer(int index, boolean enabled, View action) {
        action.setEnabled(false);
        JSONArray updated = copyOffers();
        JSONObject offer = updated.optJSONObject(index);
        if (offer == null) return;
        try {
            offer.put("enabled", enabled);
        } catch (Exception exception) {
            action.setEnabled(true);
            return;
        }
        saveOffers(updated, enabled ? "تم تشغيل العرض" : "تم إيقاف العرض");
    }

    private void confirmDelete(int index, String title, View action) {
        ui.showDialog(ui.dialog()
                .setTitle("حذف العرض")
                .setMessage("هيتشال " + title + " من المنيو. متأكد؟")
                .setNegativeButton("رجوع", null)
                .setPositiveButton("حذف", (dialog, which) -> {
                    action.setEnabled(false);
                    JSONArray updated = new JSONArray();
                    for (int i = 0; i < offers.length(); i += 1) {
                        if (i != index) updated.put(offers.opt(i));
                    }
                    saveOffers(updated, "تم حذف العرض");
                })
                .create());
    }

    private JSONArray copyOffers() {
        JSONArray copy = new JSONArray();
        for (int i = 0; i < offers.length(); i += 1) copy.put(offers.opt(i));
        return copy;
    }

    private void saveOffers(JSONArray updated, String message) {
        JSONObject body = new JSONObject();
        try {
            body.put("offers", updated);
        } catch (Exception exception) {
            ui.toast("تعذر تجهيز الطلب");
            return;
        }
        patchVenue(body, new Api.Result() {
            @Override
            public void ok(JSONObject response) {
                ui.toast(message);
                load();
            }

            @Override
            public void fail(String error) {
                ui.toast(error);
                load();
            }
        });
    }

    private void showOfferDialog() {
        LinearLayout form = ui.dialogForm();
        EditText title = ui.input("مثال: خصم نهاية الأسبوع", InputType.TYPE_CLASS_TEXT);
        form.addView(ui.text("عنوان العرض", 13, Ui.MUTED, true));
        form.addView(title, ui.spaced(ui.matchWrap(), 6));
        EditText message = ui.input("سطر يظهر للعميل (اختياري)", InputType.TYPE_CLASS_TEXT);
        form.addView(ui.text("رسالة العرض", 13, Ui.MUTED, true), ui.spaced(ui.matchWrap(), 12));
        form.addView(message, ui.spaced(ui.matchWrap(), 6));
        EditText percent = ui.input("10", InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        form.addView(ui.text("نسبة الخصم %", 13, Ui.MUTED, true), ui.spaced(ui.matchWrap(), 12));
        form.addView(percent, ui.spaced(ui.matchWrap(), 6));
        form.addView(ui.text("الخصم بيتطبق على كل المنيو", 12, Ui.MUTED, false),
                ui.spaced(ui.matchWrap(), 4));

        android.app.AlertDialog dialog = ui.dialog()
                .setTitle("عرض خصم جديد")
                .setView(form)
                .setNegativeButton("إلغاء", null)
                .setPositiveButton("حفظ", null)
                .create();
        dialog.setOnShowListener(shown -> dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(view -> {
                    double value;
                    try {
                        value = Double.parseDouble(percent.getText().toString().trim());
                    } catch (NumberFormatException exception) {
                        ui.toast("اكتب نسبة خصم صحيحة");
                        return;
                    }
                    if (!(value > 0 && value <= 100)) {
                        ui.toast("نسبة الخصم لازم تكون بين 1 و 100");
                        return;
                    }
                    JSONObject offer = new JSONObject();
                    try {
                        offer.put("id", "ofr_" + System.currentTimeMillis());
                        offer.put("enabled", true);
                        offer.put("title", title.getText().toString().trim());
                        offer.put("message", message.getText().toString().trim());
                        offer.put("discountPercent", value);
                        offer.put("scope", "all");
                        offer.put("categories", new JSONArray());
                        offer.put("productIds", new JSONArray());
                        offer.put("applyPrices", true);
                        offer.put("showPopup", true);
                        offer.put("theme", "gold");
                        offer.put("icon", "");
                        offer.put("buttonText", "اطلب دلوقتي");
                        offer.put("frequency", "session");
                        offer.put("bgImages", new JSONArray());
                    } catch (Exception exception) {
                        ui.toast("تعذر تجهيز العرض");
                        return;
                    }
                    JSONArray updated = copyOffers();
                    updated.put(offer);
                    dialog.dismiss();
                    saveOffers(updated, "تم إنشاء العرض");
                }));
        ui.showDialog(dialog);
    }

    private void renderNotice() {
        noticeBox.removeAllViews();
        noticeBox.addView(ui.sectionTitle("تنويه في المنيو"), ui.matchWrap());
        noticeBox.addView(ui.text("رسالة قصيرة تظهر فوق المنيو لكل عميل", 12, Ui.MUTED, false),
                ui.spaced(ui.matchWrap(), 6));

        JSONObject customUI = venue == null ? null : venue.optJSONObject("customUI");
        JSONObject notice = customUI == null ? null : customUI.optJSONObject("notice");
        String text = notice == null ? "" : notice.optString("text", "");
        boolean enabled = notice != null && notice.optBoolean("enabled", false);

        LinearLayout card = ui.card();
        EditText field = ui.input("مثال: النهاردة فاتحين لحد ٢ بعد نص الليل", InputType.TYPE_CLASS_TEXT);
        field.setText(text);
        card.addView(ui.text("نص التنويه", 13, Ui.MUTED, true));
        card.addView(field, ui.spaced(ui.matchWrap(), 6));

        LinearLayout toggleRow = new LinearLayout(ui.host());
        toggleRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView label = ui.text("ظاهر في المنيو", 14, Ui.INK, true);
        toggleRow.addView(label, new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        Switch toggle = new Switch(ui.host());
        toggle.setChecked(enabled);
        toggleRow.addView(toggle, ui.wrapContent());
        card.addView(toggleRow, ui.spaced(ui.matchWrap(), 12));

        Button save = ui.button("حفظ التنويه");
        save.setOnClickListener(view -> {
            String value = field.getText().toString().trim();
            if (toggle.isChecked() && value.isEmpty()) {
                ui.toast("اكتب نص التنويه الأول");
                return;
            }
            save.setEnabled(false);
            JSONObject body = new JSONObject();
            JSONObject payload = new JSONObject();
            try {
                payload.put("enabled", toggle.isChecked());
                payload.put("text", value);
                body.put("notice", payload);
            } catch (Exception exception) {
                save.setEnabled(true);
                return;
            }
            patchVenue(body, new Api.Result() {
                @Override
                public void ok(JSONObject response) {
                    save.setEnabled(true);
                    ui.toast(toggle.isChecked() ? "التنويه ظاهر في المنيو" : "تم إخفاء التنويه");
                    load();
                }

                @Override
                public void fail(String message) {
                    save.setEnabled(true);
                    ui.toast(message);
                }
            });
        });
        card.addView(save, ui.spaced(ui.matchWrap(), 14));
        noticeBox.addView(card, ui.spaced(ui.matchWrap(), 12));
    }

    private String percentText(double value) {
        return String.format(Locale.US, "%.0f%%", value);
    }
}
