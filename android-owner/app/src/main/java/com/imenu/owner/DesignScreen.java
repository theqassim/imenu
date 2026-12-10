package com.imenu.owner;

import android.text.InputType;
import android.view.Gravity;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

/** The menu's look: theme, main colour and font. */
final class DesignScreen extends Screen {
    private LinearLayout bodyBox;
    private JSONObject venue;
    private String theme = "classic";
    private String font = "Tajawal";
    private String color = "#B78728";

    DesignScreen(MainActivity host) {
        super(host);
    }

    @Override
    void build() {
        header("تصميم المنيو", "store");
        bodyBox = new LinearLayout(ui.host());
        bodyBox.setOrientation(LinearLayout.VERTICAL);
        body.addView(bodyBox, ui.spaced(ui.matchWrap(), 16));
        loadVenue(restaurant -> {
            venue = restaurant;
            JSONObject customUI = restaurant.optJSONObject("customUI");
            if (customUI != null) {
                theme = "booking".equals(customUI.optString("menuTheme", "classic")) ? "booking" : "classic";
                font = customUI.optString("fontFamily", "Tajawal");
                String saved = customUI.optString("primaryColor", "");
                if (saved.matches("^#[0-9a-fA-F]{6}$")) color = saved;
            }
            render();
        }, message -> {
            bodyBox.removeAllViews();
            bodyBox.addView(ui.banner(message), ui.matchWrap());
        });
    }

    private void render() {
        bodyBox.removeAllViews();

        LinearLayout themeCard = ui.card();
        themeCard.addView(ui.sectionTitle("شكل المنيو"), ui.matchWrap());
        themeCard.addView(ui.text("الكلاسيك هو الشكل الافتراضي، وشكل الحجز بيبدأ بميعاد الحجز",
                12, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 6));
        LinearLayout themeRow = new LinearLayout(ui.host());
        themeRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView classic = ui.chip("كلاسيك", "classic".equals(theme) ? Ui.PRIMARY : Ui.TINT,
                "classic".equals(theme) ? Ui.WHITE : Ui.PRIMARY);
        classic.setPadding(ui.dp(18), ui.dp(8), ui.dp(18), ui.dp(8));
        classic.setOnClickListener(view -> {
            theme = "classic";
            render();
        });
        TextView booking = ui.chip("حجز", "booking".equals(theme) ? Ui.PRIMARY : Ui.TINT,
                "booking".equals(theme) ? Ui.WHITE : Ui.PRIMARY);
        booking.setPadding(ui.dp(18), ui.dp(8), ui.dp(18), ui.dp(8));
        booking.setOnClickListener(view -> {
            theme = "booking";
            render();
        });
        themeRow.addView(classic, ui.wrapContent());
        LinearLayout.LayoutParams bookingParams = ui.wrapContent();
        bookingParams.setMarginStart(ui.dp(8));
        themeRow.addView(booking, bookingParams);
        themeCard.addView(themeRow, ui.spaced(ui.matchWrap(), 12));
        bodyBox.addView(themeCard, ui.matchWrap());

        LinearLayout colorCard = ui.card();
        colorCard.addView(ui.sectionTitle("اللون الرئيسي"), ui.matchWrap());
        final EditText colorField = ui.input("#B78728", InputType.TYPE_CLASS_TEXT);
        colorField.setText(color);
        colorCard.addView(colorField, ui.spaced(ui.matchWrap(), 12));
        LinearLayout swatches = new LinearLayout(ui.host());
        swatches.setGravity(Gravity.CENTER_VERTICAL);
        String[] presets = {"#B78728", "#5B3DF5", "#0EA5A0", "#E11D48", "#16A34A"};
        for (String preset : presets) {
            android.view.View dot = new android.view.View(ui.host());
            android.graphics.drawable.GradientDrawable background = ui.round(
                    android.graphics.Color.parseColor(preset), 16);
            dot.setBackground(background);
            dot.setOnClickListener(view -> {
                color = preset;
                colorField.setText(preset);
            });
            LinearLayout.LayoutParams dotParams = new LinearLayout.LayoutParams(ui.dp(32), ui.dp(32));
            dotParams.setMarginEnd(ui.dp(10));
            swatches.addView(dot, dotParams);
        }
        colorCard.addView(swatches, ui.spaced(ui.matchWrap(), 12));
        bodyBox.addView(colorCard, ui.spaced(ui.matchWrap(), 14));

        LinearLayout fontCard = ui.card();
        fontCard.addView(ui.sectionTitle("الخط"), ui.matchWrap());
        LinearLayout fontRow = new LinearLayout(ui.host());
        fontRow.setGravity(Gravity.CENTER_VERTICAL);
        String[] fonts = {"Tajawal", "Cairo", "Almarai", "Amiri"};
        for (String option : fonts) {
            TextView chip = ui.chip(option, option.equals(font) ? Ui.PRIMARY : Ui.TINT,
                    option.equals(font) ? Ui.WHITE : Ui.PRIMARY);
            chip.setPadding(ui.dp(14), ui.dp(8), ui.dp(14), ui.dp(8));
            chip.setOnClickListener(view -> {
                font = option;
                render();
            });
            LinearLayout.LayoutParams params = ui.wrapContent();
            params.setMarginEnd(ui.dp(8));
            fontRow.addView(chip, params);
        }
        fontCard.addView(fontRow, ui.spaced(ui.matchWrap(), 12));
        bodyBox.addView(fontCard, ui.spaced(ui.matchWrap(), 14));

        Button save = ui.button("حفظ التصميم");
        save.setOnClickListener(view -> {
            String hex = colorField.getText().toString().trim();
            if (!hex.matches("^#[0-9a-fA-F]{6}$")) {
                ui.toast("اكتب اللون بالشكل #B78728");
                return;
            }
            color = hex;
            save.setEnabled(false);
            JSONObject design = new JSONObject();
            JSONObject body = new JSONObject();
            try {
                design.put("menuTheme", theme);
                design.put("primaryColor", hex);
                design.put("fontFamily", font);
                body.put("design", design);
            } catch (Exception exception) {
                save.setEnabled(true);
                return;
            }
            patchVenue(body, new Api.Result() {
                @Override
                public void ok(JSONObject response) {
                    save.setEnabled(true);
                    ui.toast("تم حفظ التصميم");
                }

                @Override
                public void fail(String message) {
                    save.setEnabled(true);
                    ui.toast(message);
                }
            });
        });
        bodyBox.addView(save, ui.spaced(ui.matchWrap(), 18));
    }
}
