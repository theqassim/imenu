package com.imenu.owner;

import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;

import org.json.JSONArray;
import org.json.JSONObject;

/** Booking requests waiting for the owner's yes or no. */
final class ReservationsScreen extends Screen {
    private LinearLayout list;
    private JSONArray requests = new JSONArray();

    ReservationsScreen(MainActivity host) {
        super(host);
    }

    @Override
    void build() {
        header("طلبات الحجز", "more");
        list = new LinearLayout(ui.host());
        list.setOrientation(LinearLayout.VERTICAL);
        body.addView(list, ui.spaced(ui.matchWrap(), 16));
        load();
    }

    private void load() {
        list.removeAllViews();
        list.addView(ui.text("جارٍ التحميل…", 13, Ui.MUTED, false));
        api.get("/api/v1/reservations/requests", new Api.Result() {
            @Override
            public void ok(JSONObject response) {
                JSONArray rows = response.optJSONArray("data");
                requests = rows == null ? new JSONArray() : rows;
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
        int pending = 0;
        for (int i = 0; i < requests.length(); i += 1) {
            JSONObject row = requests.optJSONObject(i);
            if (row != null && "pending".equals(row.optString("status", "pending"))) pending += 1;
        }
        list.addView(ui.sectionTitle(pending > 0 ? "مستني ردك (" + pending + ")" : "مفيش طلبات مستنية"),
                ui.matchWrap());
        if (requests.length() == 0) {
            list.addView(ui.emptyState("أول ما يجي طلب حجز هتلاقيه هنا", R.drawable.ic_notification),
                    ui.spaced(ui.matchWrap(), 12));
            return;
        }
        for (int i = 0; i < requests.length(); i += 1) {
            JSONObject row = requests.optJSONObject(i);
            if (row != null) list.addView(requestCard(row), ui.spaced(ui.matchWrap(), 12));
        }
    }

    private View requestCard(JSONObject request) {
        LinearLayout card = ui.card();
        String status = request.optString("status", "pending");
        LinearLayout top = new LinearLayout(ui.host());
        top.setGravity(Gravity.CENTER_VERTICAL);
        String name = request.optString("name", "عميل");
        top.addView(ui.text(name, 16, Ui.INK, true),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        top.addView(statusChip(status), ui.wrapContent());
        card.addView(top, ui.matchWrap());

        String phone = request.optString("phone", "");
        if (!phone.isEmpty()) {
            card.addView(ui.text(phone, 13, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 6));
        }
        card.addView(ui.text(request.optInt("seats", 0) + " أفراد", 13, Ui.INK, false),
                ui.spaced(ui.matchWrap(), 4));

        if ("pending".equals(status)) {
            String id = request.optString("_id", "");
            LinearLayout actions = new LinearLayout(ui.host());
            actions.setGravity(Gravity.CENTER_VERTICAL);
            Button approve = ui.smallButton("قبول", R.drawable.ic_add);
            approve.setOnClickListener(view -> act(id, "approved", view));
            actions.addView(approve, ui.wrapContent());
            Button reject = ui.smallButton("رفض", R.drawable.ic_delete);
            reject.setTextColor(Ui.DANGER);
            reject.setOnClickListener(view -> act(id, "rejected", view));
            actions.addView(reject, ui.spaced(ui.wrapContent(), 0));
            card.addView(actions, ui.spaced(ui.matchWrap(), 12));
        }
        return card;
    }

    private View statusChip(String status) {
        if ("approved".equals(status)) return ui.chip("مقبول", Ui.SUCCESS_TINT, Ui.SUCCESS);
        if ("rejected".equals(status)) return ui.chip("مرفوض", Ui.DANGER_TINT, Ui.DANGER);
        return ui.chip("مستني", Ui.WARN_TINT, Ui.WARN);
    }

    private void act(String id, String status, View action) {
        action.setEnabled(false);
        JSONObject body = new JSONObject();
        try {
            body.put("status", status);
        } catch (Exception exception) {
            action.setEnabled(true);
            return;
        }
        api.patch("/api/v1/reservations/action/" + id, body, new Api.Result() {
            @Override
            public void ok(JSONObject response) {
                ui.toast("approved".equals(status) ? "تم قبول الحجز" : "تم رفض الحجز");
                load();
            }

            @Override
            public void fail(String message) {
                action.setEnabled(true);
                ui.toast(message);
            }
        });
    }
}
