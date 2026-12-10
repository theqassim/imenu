package com.imenu.owner;

import android.widget.LinearLayout;

/** One section of the app. Each screen builds its own views into the shared content column. */
abstract class Screen {
    protected final MainActivity host;
    protected final Ui ui;
    protected final Api api;
    protected final Session session;
    protected LinearLayout body;

    Screen(MainActivity host) {
        this.host = host;
        this.ui = host.ui();
        this.api = host.api();
        this.session = host.session();
    }

    final void mount(LinearLayout container) {
        body = container;
        body.removeAllViews();
        build();
    }

    abstract void build();

    /** Called when the screen is replaced or the app goes to the background. */
    void onHide() {
    }

    /** A back arrow and the section title, for sections reached from "المزيد". */
    protected void header(String title, String backSection) {
        android.widget.LinearLayout row = new android.widget.LinearLayout(ui.host());
        row.setGravity(android.view.Gravity.CENTER_VERTICAL);
        android.view.View back = ui.iconCircle(R.drawable.ic_chevron, Ui.PRIMARY, Ui.TINT, 38, 10);
        back.setContentDescription("رجوع");
        back.setOnClickListener(view -> host.openSection(backSection));
        row.addView(back, new android.widget.LinearLayout.LayoutParams(ui.dp(38), ui.dp(38)));
        android.widget.TextView label = ui.text(title, 20, Ui.INK, true);
        label.setTypeface(ui.extra());
        android.widget.LinearLayout.LayoutParams params =
                new android.widget.LinearLayout.LayoutParams(0,
                        android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        params.setMarginStart(ui.dp(12));
        row.addView(label, params);
        body.addView(row, ui.matchWrap());
    }

    /** Loads the venue document (customUI, offers, settings) for screens that edit it. */
    protected void loadVenue(java.util.function.Consumer<org.json.JSONObject> ok,
                             java.util.function.Consumer<String> fail) {
        api.get("/api/v1/restaurants/my-restaurant", new Api.Result() {
            @Override
            public void ok(org.json.JSONObject response) {
                org.json.JSONObject data = response.optJSONObject("data");
                org.json.JSONObject restaurant = data == null ? null : data.optJSONObject("restaurant");
                if (restaurant == null) fail.accept("تعذر قراءة بيانات المكان");
                else ok.accept(restaurant);
            }

            @Override
            public void fail(String message) {
                fail.accept(message);
            }
        });
    }

    protected void patchVenue(org.json.JSONObject body, Api.Result result) {
        api.patch("/api/v1/restaurants/" + venueId(), body, result);
    }

    protected String venueId() {
        String id = session.venueId();
        return id == null ? "" : id;
    }
}
