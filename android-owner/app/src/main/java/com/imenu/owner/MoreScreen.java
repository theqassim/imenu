package com.imenu.owner;

import android.widget.LinearLayout;

/** Everything that is not a main tab: reservations, marketing, settings, support, sign out. */
final class MoreScreen extends Screen {

    MoreScreen(MainActivity host) {
        super(host);
    }

    @Override
    void build() {
        body.addView(ui.sectionTitle("المزيد"), ui.matchWrap());
        body.addView(ui.text("كل حاجة تانية في مكانك", 13, Ui.MUTED, false),
                ui.spaced(ui.matchWrap(), 6));

        LinearLayout list = ui.card();
        list.setPadding(ui.dp(6), ui.dp(6), ui.dp(6), ui.dp(6));
        row(list, "طلبات الحجز", "اعتماد أو رفض حجوزات العملاء", R.drawable.ic_notification,
                () -> host.openSection("reservations"));
        row(list, "العروض والتنويهات", "عروض الخصم ورسالة تظهر في المنيو", R.drawable.ic_apps,
                () -> host.openSection("offers"));
        row(list, "الكوبونات", "أكواد الخصم واستخدامها", R.drawable.ic_link,
                () -> host.openSection("coupons"));
        row(list, "إعدادات المنيو", "استقبال الطلبات والضريبة والخدمة والحجز", R.drawable.ic_edit,
                () -> host.openSection("settings"));
        body.addView(list, ui.spaced(ui.matchWrap(), 16));

        LinearLayout support = ui.card();
        support.setPadding(ui.dp(6), ui.dp(6), ui.dp(6), ui.dp(6));
        row(support, "التواصل والدعم", "أرقام الدعم وروابط المكان", R.drawable.ic_headset,
                () -> host.openSection("contact"));
        row(support, "تسجيل الخروج", "الخروج من حساب المكان", R.drawable.ic_logout,
                host::confirmLogout);
        body.addView(support, ui.spaced(ui.matchWrap(), 12));

        body.addView(ui.text("iMenu Partner", 12, Ui.MUTED, false),
                ui.spaced(ui.wrapContent(), 24));
    }

    private void row(LinearLayout parent, String title, String subtitle, int icon,
                     Runnable action) {
        LinearLayout item = new LinearLayout(ui.host());
        item.setOrientation(LinearLayout.HORIZONTAL);
        item.setGravity(android.view.Gravity.CENTER_VERTICAL);
        item.setPadding(ui.dp(10), ui.dp(12), ui.dp(10), ui.dp(12));
        ui.makePressable(item, 0x00000000, 0, 16);
        item.addView(ui.iconCircle(icon, Ui.PRIMARY, Ui.TINT, 44, 11),
                new LinearLayout.LayoutParams(ui.dp(44), ui.dp(44)));
        LinearLayout texts = new LinearLayout(ui.host());
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.addView(ui.text(title, 15, Ui.INK, true));
        texts.addView(ui.text(subtitle, 12, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 3));
        LinearLayout.LayoutParams textParams = new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        textParams.setMarginStart(ui.dp(12));
        item.addView(texts, textParams);
        item.setOnClickListener(view -> action.run());
        parent.addView(item, ui.matchWrap());
    }
}
