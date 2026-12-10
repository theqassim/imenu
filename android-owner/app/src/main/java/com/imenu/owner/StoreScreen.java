package com.imenu.owner;

import android.view.Gravity;
import android.widget.LinearLayout;

/** The venue's public face: store page, QR code and the menu design. */
final class StoreScreen extends Screen {

    StoreScreen(MainActivity host) {
        super(host);
    }

    @Override
    void build() {
        body.addView(ui.sectionTitle("المتجر"), ui.matchWrap());
        body.addView(ui.text("صفحة المتجر والتصميم", 13, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 6));

        LinearLayout list = ui.card();
        list.setPadding(ui.dp(6), ui.dp(6), ui.dp(6), ui.dp(6));
        entry(list, "صفحة المتجر", "اللوجو والاسم واللون والروابط", R.drawable.ic_link, "store-page");
        entry(list, "كود QR", "كود يدخل العميل على صفحة المتجر", R.drawable.ic_image, "qr");
        entry(list, "تصميم المنيو", "الثيم والألوان والخط والخلفية", R.drawable.ic_edit, "design");
        body.addView(list, ui.spaced(ui.matchWrap(), 16));

        String venue = session.venueName();
        LinearLayout share = ui.card();
        share.addView(ui.text("رابط المنيو", 13, Ui.MUTED, true));
        share.addView(ui.text(menuLink(), 14, Ui.PRIMARY, true), ui.spaced(ui.matchWrap(), 6));
        share.addView(ui.text("أي عميل يفتح الرابط ده يشوف منيوك ويطلب", 12, Ui.MUTED, false),
                ui.spaced(ui.matchWrap(), 4));
        body.addView(share, ui.spaced(ui.matchWrap(), 12));
        if (venue.isEmpty()) return;
    }

    private String menuLink() {
        String slug = session.raw().getString("restaurant_slug", "");
        return slug.isEmpty() ? "https://www.imenueg.com" : "https://www.imenueg.com/menu/" + slug;
    }

    private void entry(LinearLayout parent, String title, String subtitle, int icon, String section) {
        LinearLayout item = new LinearLayout(ui.host());
        item.setOrientation(LinearLayout.HORIZONTAL);
        item.setGravity(Gravity.CENTER_VERTICAL);
        item.setPadding(ui.dp(10), ui.dp(12), ui.dp(10), ui.dp(12));
        ui.makePressable(item, 0x00000000, 0, 16);
        item.addView(ui.iconCircle(icon, Ui.PRIMARY, Ui.TINT, 44, 11),
                new LinearLayout.LayoutParams(ui.dp(44), ui.dp(44)));
        LinearLayout texts = new LinearLayout(ui.host());
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.addView(ui.text(title, 15, Ui.INK, true));
        texts.addView(ui.text(subtitle, 12, Ui.MUTED, false), ui.spaced(ui.matchWrap(), 3));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        params.setMarginStart(ui.dp(12));
        item.addView(texts, params);
        item.setOnClickListener(view -> host.openSection(section));
        parent.addView(item, ui.matchWrap());
    }
}
