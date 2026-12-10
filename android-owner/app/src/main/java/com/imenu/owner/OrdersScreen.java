package com.imenu.owner;

import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/** Orders that arrive from the online menu, live, with the two actions an owner needs on the go. */
final class OrdersScreen extends Screen {
    private static final long POLL_MS = 15_000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            reload();
            handler.postDelayed(this, POLL_MS);
        }
    };
    private LinearLayout list;
    private TextView statusLine;
    private boolean loading;
    private JSONArray waiting = new JSONArray();
    private JSONArray active = new JSONArray();

    OrdersScreen(MainActivity host) {
        super(host);
    }

    @Override
    void build() {
        LinearLayout header = new LinearLayout(ui.host());
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.addView(ui.sectionTitle("طلبات المنيو"),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        View refresh = ui.iconCircle(R.drawable.ic_refresh, Ui.PRIMARY, Ui.TINT, 42, 11);
        refresh.setContentDescription("تحديث");
        refresh.setOnClickListener(view -> {
            view.animate().rotationBy(360).setDuration(600).start();
            reload();
        });
        header.addView(refresh, new LinearLayout.LayoutParams(ui.dp(42), ui.dp(42)));
        body.addView(header, ui.matchWrap());

        statusLine = ui.text("بيتحدّث تلقائياً كل ١٥ ثانية", 12, Ui.MUTED, false);
        body.addView(statusLine, ui.spaced(ui.matchWrap(), 6));

        list = new LinearLayout(ui.host());
        list.setOrientation(LinearLayout.VERTICAL);
        body.addView(list, ui.spaced(ui.matchWrap(), 16));

        reload();
        handler.removeCallbacks(poll);
        handler.postDelayed(poll, POLL_MS);
    }

    @Override
    void onHide() {
        handler.removeCallbacks(poll);
    }

    private void reload() {
        if (loading) return;
        String venue = venueId();
        if (venue.isEmpty()) {
            // Cold start: the venue id arrives with the first restaurant call, so wait for it
            // instead of showing an error the owner can do nothing about.
            if (statusLine != null) statusLine.setText("جارٍ تجهيز بيانات المكان…");
            handler.removeCallbacks(poll);
            handler.postDelayed(this::reload, 1200);
            return;
        }
        loading = true;
        // Two sources: orders still waiting in the POS inbox, and the orders the venue is working on.
        api.get("/api/v1/live-orders/inbox", new Api.Result() {
            @Override
            public void ok(JSONObject body) {
                JSONObject data = body.optJSONObject("data");
                JSONArray rows = data == null ? null : data.optJSONArray("orders");
                waiting = rows == null ? new JSONArray() : rows;
                loadActive(venue);
            }

            @Override
            public void fail(String message) {
                // The inbox is additive: if it is unavailable the accepted orders still matter.
                waiting = new JSONArray();
                loadActive(venue);
            }
        });
    }

    private void loadActive(String venue) {
        api.get("/api/v1/orders/active/" + venue, new Api.Result() {
            @Override
            public void ok(JSONObject body) {
                loading = false;
                JSONObject data = body.optJSONObject("data");
                JSONArray orders = data == null ? null : data.optJSONArray("orders");
                active = orders == null ? new JSONArray() : orders;
                renderOrders();
            }

            @Override
            public void fail(String message) {
                loading = false;
                renderError(message);
            }
        });
    }

    private void renderError(String message) {
        if (list == null) return;
        list.removeAllViews();
        list.addView(ui.banner(message), ui.matchWrap());
    }

    private void renderOrders() {
        if (list == null) return;
        list.removeAllViews();
        int waitingCount = waiting.length();
        int activeCount = active.length();
        if (waitingCount == 0 && activeCount == 0) {
            statusLine.setText("مفيش طلبات جديدة دلوقتي");
            list.addView(ui.emptyState("أول ما يجي طلب من المنيو هتلاقيه هنا", R.drawable.ic_notification),
                    ui.matchWrap());
            return;
        }
        statusLine.setText(waitingCount > 0
                ? waitingCount + " طلب مستني الكاشير · " + activeCount + " شغّال"
                : activeCount + " طلب شغّال");

        if (waitingCount > 0) {
            list.addView(ui.sectionTitle("مستني الكاشير (" + waitingCount + ")"), ui.matchWrap());
            list.addView(ui.text("طلب من المنيو لسه الكاشير ماستلمهوش. مش محتاج منك حاجة هنا.",
                    12, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 6));
            for (int i = 0; i < waitingCount; i += 1) {
                JSONObject order = waiting.optJSONObject(i);
                if (order != null) {
                    View card = orderCard(order);
                    card.setAlpha(0.92f);
                    list.addView(card, ui.spaced(ui.matchWrap(), 12));
                }
            }
        }

        if (activeCount > 0) {
            list.addView(ui.sectionTitle("شغّال دلوقتي (" + activeCount + ")"),
                    ui.spaced(ui.matchWrap(), waitingCount > 0 ? 22 : 0));
            for (int i = 0; i < activeCount; i += 1) {
                JSONObject order = active.optJSONObject(i);
                if (order != null) list.addView(orderCard(order), ui.spaced(ui.matchWrap(), 12));
            }
        }
    }

    private View orderCard(JSONObject order) {
        LinearLayout card = ui.card();
        String status = order.optString("status", "pending");
        boolean isWaiting = order.optBoolean("waiting", false);

        LinearLayout top = new LinearLayout(ui.host());
        top.setGravity(Gravity.CENTER_VERTICAL);
        String number = order.optString("orderNum", "");
        top.addView(ui.text(number.isEmpty() ? "طلب جديد" : "طلب #" + number, 17, Ui.INK, true),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        top.addView(isWaiting ? waitingChip() : statusChip(status), ui.wrapContent());
        card.addView(top, ui.matchWrap());

        LinearLayout meta = new LinearLayout(ui.host());
        meta.setGravity(Gravity.CENTER_VERTICAL);
        String table = order.optString("tableNumber", "");
        String type = order.optString("type", "");
        String place = table.isEmpty() ? (type.isEmpty() ? "منيو أونلاين" : type) : table;
        meta.addView(ui.text(place, 13, Ui.MUTED, false),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        meta.addView(ui.text(time(order.optString("createdAt", "")), 12, Ui.MUTED, false),
                ui.wrapContent());
        card.addView(meta, ui.spaced(ui.matchWrap(), 6));

        String customer = order.optString("customerName", "");
        String phone = order.optString("phone", "");
        if (!customer.isEmpty() || !phone.isEmpty()) {
            String line = customer + (phone.isEmpty() ? "" : " · " + phone);
            card.addView(ui.text(line, 12, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 4));
        }

        JSONArray items = order.optJSONArray("items");
        if (items != null) {
            for (int i = 0; i < items.length(); i += 1) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                String name = item.optString("name", "");
                String size = item.optString("sizeName", "");
                int qty = item.optInt("qty", 1);
                double price = item.optDouble("price", 0);
                LinearLayout row = new LinearLayout(ui.host());
                row.setGravity(Gravity.CENTER_VERTICAL);
                String label = "×" + qty + "  " + name + (size.isEmpty() ? "" : " (" + size + ")");
                row.addView(ui.text(label, 13, Ui.INK, false),
                        new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
                row.addView(ui.text(money(price * qty), 13, Ui.MUTED, false), ui.wrapContent());
                card.addView(row, ui.spaced(ui.matchWrap(), 6));
            }
        }

        String notes = order.optString("notes", "");
        if (!notes.isEmpty()) {
            card.addView(ui.text("ملاحظات: " + notes, 12, Ui.WARN, false), ui.spaced(ui.matchWrap(), 8));
        }

        LinearLayout totalRow = new LinearLayout(ui.host());
        totalRow.setGravity(Gravity.CENTER_VERTICAL);
        totalRow.addView(ui.text("الإجمالي", 14, Ui.INK, true),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        totalRow.addView(ui.text(money(order.optDouble("totalPrice", 0)), 16, Ui.PRIMARY, true),
                ui.wrapContent());
        card.addView(totalRow, ui.spaced(ui.matchWrap(), 12));

        LinearLayout actions = new LinearLayout(ui.host());
        actions.setGravity(Gravity.CENTER_VERTICAL);
        String id = order.optString("_id", "");
        if (isWaiting) {
            // The POS owns these; the app only shows them.
            actions.setVisibility(View.GONE);
        } else if ("pending".equals(status)) {
            android.widget.Button start = ui.smallButton("بدء التحضير", R.drawable.ic_restaurant);
            start.setOnClickListener(view -> setStatus(id, "preparing", view));
            actions.addView(start, ui.wrapContent());
            android.widget.Button cancel = ui.smallButton("إلغاء", R.drawable.ic_delete);
            cancel.setTextColor(Ui.DANGER);
            cancel.setOnClickListener(view -> confirmCancel(id, view));
            actions.addView(cancel, ui.spaced(ui.wrapContent(), 0));
        } else if ("preparing".equals(status)) {
            android.widget.Button done = ui.smallButton("تم الانتهاء", R.drawable.ic_refresh);
            done.setOnClickListener(view -> setStatus(id, "completed", view));
            actions.addView(done, ui.wrapContent());
        }
        if (actions.getChildCount() > 0) card.addView(actions, ui.spaced(ui.matchWrap(), 12));
        return card;
    }

    private View statusChip(String status) {
        if ("preparing".equals(status)) return ui.chip("قيد التحضير", Ui.WARN_TINT, Ui.WARN);
        return ui.chip("جديد", Ui.SUCCESS_TINT, Ui.SUCCESS);
    }

    private View waitingChip() {
        return ui.chip("مستني الكاشير", Ui.TINT, Ui.PRIMARY);
    }

    private void setStatus(String orderId, String status, View action) {
        action.setEnabled(false);
        JSONObject body = new JSONObject();
        try {
            body.put("status", status);
        } catch (Exception ignored) {
            // JSONObject only throws for non-serialisable values; a string status is always fine.
        }
        api.patch("/api/v1/orders/status/" + orderId, body, new Api.Result() {
            @Override
            public void ok(JSONObject response) {
                ui.toast("تم تحديث الطلب");
                reload();
            }

            @Override
            public void fail(String message) {
                action.setEnabled(true);
                ui.toast(message);
            }
        });
    }

    private void confirmCancel(String orderId, View action) {
        ui.showDialog(ui.dialog()
                .setTitle("إلغاء الطلب")
                .setMessage("العميل هيتلغى طلبه خالص. متأكد؟")
                .setNegativeButton("رجوع", null)
                .setPositiveButton("إلغاء الطلب", (dialog, which) -> {
                    action.setEnabled(false);
                    api.patch("/api/v1/orders/" + orderId + "/cancel", null, new Api.Result() {
                        @Override
                        public void ok(JSONObject response) {
                            ui.toast("تم إلغاء الطلب");
                            reload();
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

    private String money(double value) {
        return String.format(Locale.US, "%.0f ج.م", value);
    }

    private String time(String iso) {
        if (iso == null || iso.isEmpty()) return "";
        try {
            SimpleDateFormat parser = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US);
            parser.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date date = parser.parse(iso.length() > 19 ? iso.substring(0, 19) : iso);
            if (date == null) return "";
            SimpleDateFormat display = new SimpleDateFormat("h:mm a", Locale.US);
            return display.format(date);
        } catch (Exception exception) {
            return "";
        }
    }
}
