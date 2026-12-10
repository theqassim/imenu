package com.imenu.owner;

import android.text.InputType;
import android.view.Gravity;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Switch;
import android.widget.TextView;

import org.json.JSONObject;

/** The switches that decide how the online menu behaves for customers. */
final class MenuSettingsScreen extends Screen {
    private LinearLayout bodyBox;
    private JSONObject venue;

    MenuSettingsScreen(MainActivity host) {
        super(host);
    }

    @Override
    void build() {
        header("إعدادات المنيو", "more");
        bodyBox = new LinearLayout(ui.host());
        bodyBox.setOrientation(LinearLayout.VERTICAL);
        body.addView(bodyBox, ui.spaced(ui.matchWrap(), 16));
        loadVenue(restaurant -> {
            venue = restaurant;
            loadLiveOrders();
        }, message -> {
            bodyBox.removeAllViews();
            bodyBox.addView(ui.banner(message), ui.matchWrap());
        });
    }

    private void loadLiveOrders() {
        api.get("/api/v1/live-orders/settings", new Api.Result() {
            @Override
            public void ok(JSONObject response) {
                JSONObject data = response.optJSONObject("data");
                boolean enabled = data != null && data.optBoolean("enabled", false);
                render(enabled);
            }

            @Override
            public void fail(String message) {
                render(false);
            }
        });
    }

    private void render(boolean ordersEnabled) {
        bodyBox.removeAllViews();

        // Order mode -------------------------------------------------------------------
        LinearLayout orderCard = ui.card();
        orderCard.addView(ui.sectionTitle("استقبال الطلبات"), ui.matchWrap());
        orderCard.addView(ui.text("لما يكون مقفول، المنيو يبقى للعرض بس ومحدش يقدر يطلب",
                12, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 6));
        LinearLayout orderRow = new LinearLayout(ui.host());
        orderRow.setGravity(Gravity.CENTER_VERTICAL);
        orderRow.addView(ui.text("العميل يطلب من المنيو", 14, Ui.INK, true),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        Switch orderSwitch = new Switch(ui.host());
        orderSwitch.setChecked(ordersEnabled);
        orderRow.addView(orderSwitch, ui.wrapContent());
        orderCard.addView(orderRow, ui.spaced(ui.matchWrap(), 12));
        orderSwitch.setOnCheckedChangeListener((button, checked) -> {
            button.setEnabled(false);
            JSONObject body = new JSONObject();
            try {
                body.put("enabled", checked);
            } catch (Exception exception) {
                button.setEnabled(true);
                return;
            }
            api.patch("/api/v1/live-orders/settings", body, new Api.Result() {
                @Override
                public void ok(JSONObject response) {
                    button.setEnabled(true);
                    ui.toast(checked ? "المنيو بقى بيستقبل طلبات" : "المنيو بقى للعرض بس");
                }

                @Override
                public void fail(String message) {
                    button.setEnabled(true);
                    button.setChecked(!checked);
                    ui.toast(message);
                }
            });
        });
        bodyBox.addView(orderCard, ui.matchWrap());

        // Tax and service --------------------------------------------------------------
        LinearLayout moneyCard = ui.card();
        moneyCard.addView(ui.sectionTitle("الضريبة والخدمة"), ui.matchWrap());
        EditText tax = ui.input("0", InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        tax.setText(venue == null ? "0" : trimNumber(venue.optDouble("taxRate", 0)));
        moneyCard.addView(ui.text("نسبة الضريبة %", 13, Ui.MUTED, true), ui.spaced(ui.matchWrap(), 12));
        moneyCard.addView(tax, ui.spaced(ui.matchWrap(), 6));
        EditText service = ui.input("0", InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        service.setText(venue == null ? "0" : trimNumber(venue.optDouble("serviceRate", 0)));
        moneyCard.addView(ui.text("نسبة الخدمة %", 13, Ui.MUTED, true), ui.spaced(ui.matchWrap(), 12));
        moneyCard.addView(service, ui.spaced(ui.matchWrap(), 6));
        Button saveMoney = ui.button("حفظ النسب");
        saveMoney.setOnClickListener(view -> {
            saveMoney.setEnabled(false);
            JSONObject body = new JSONObject();
            try {
                body.put("taxRate", number(tax.getText().toString()));
                body.put("serviceRate", number(service.getText().toString()));
            } catch (Exception exception) {
                saveMoney.setEnabled(true);
                return;
            }
            patchVenue(body, new Api.Result() {
                @Override
                public void ok(JSONObject response) {
                    saveMoney.setEnabled(true);
                    ui.toast("تم حفظ النسب");
                }

                @Override
                public void fail(String message) {
                    saveMoney.setEnabled(true);
                    ui.toast(message);
                }
            });
        });
        moneyCard.addView(saveMoney, ui.spaced(ui.matchWrap(), 14));
        bodyBox.addView(moneyCard, ui.spaced(ui.matchWrap(), 14));

        // Reservations -----------------------------------------------------------------
        JSONObject reservationSettings = venue == null ? null : venue.optJSONObject("reservationSettings");
        boolean reservationsOn = reservationSettings != null && reservationSettings.optBoolean("isEnabled", false);
        int seats = reservationSettings == null ? 0 : reservationSettings.optInt("totalSeats", 0);

        LinearLayout reservationCard = ui.card();
        reservationCard.addView(ui.sectionTitle("الحجز"), ui.matchWrap());
        LinearLayout reservationRow = new LinearLayout(ui.host());
        reservationRow.setGravity(Gravity.CENTER_VERTICAL);
        reservationRow.addView(ui.text("استقبال حجوزات من المنيو", 14, Ui.INK, true),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        Switch reservationSwitch = new Switch(ui.host());
        reservationSwitch.setChecked(reservationsOn);
        reservationRow.addView(reservationSwitch, ui.wrapContent());
        reservationCard.addView(reservationRow, ui.spaced(ui.matchWrap(), 12));
        EditText seatsField = ui.input("عدد المقاعد", InputType.TYPE_CLASS_NUMBER);
        seatsField.setText(String.valueOf(seats));
        reservationCard.addView(ui.text("عدد المقاعد المتاحة", 13, Ui.MUTED, true),
                ui.spaced(ui.matchWrap(), 12));
        reservationCard.addView(seatsField, ui.spaced(ui.matchWrap(), 6));
        Button saveReservation = ui.button("حفظ إعدادات الحجز");
        saveReservation.setOnClickListener(view -> {
            saveReservation.setEnabled(false);
            JSONObject body = new JSONObject();
            try {
                body.put("restaurantId", venueId());
                body.put("isEnabled", reservationSwitch.isChecked());
                body.put("totalSeats", (int) number(seatsField.getText().toString()));
            } catch (Exception exception) {
                saveReservation.setEnabled(true);
                return;
            }
            api.patch("/api/v1/reservations/settings", body, new Api.Result() {
                @Override
                public void ok(JSONObject response) {
                    saveReservation.setEnabled(true);
                    ui.toast("تم حفظ إعدادات الحجز");
                }

                @Override
                public void fail(String message) {
                    saveReservation.setEnabled(true);
                    ui.toast(message);
                }
            });
        });
        reservationCard.addView(saveReservation, ui.spaced(ui.matchWrap(), 14));
        bodyBox.addView(reservationCard, ui.spaced(ui.matchWrap(), 14));
    }

    private String trimNumber(double value) {
        if (value == Math.rint(value)) return String.valueOf((long) value);
        return String.valueOf(value);
    }

    private double number(String raw) {
        try {
            return Double.parseDouble(raw.trim());
        } catch (Exception exception) {
            return 0;
        }
    }
}
