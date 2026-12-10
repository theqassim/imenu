package com.imenu.owner;

/** A section that is on the roadmap but not built yet. Never pretends to be finished. */
final class PlaceholderScreen extends Screen {
    private final String title;

    PlaceholderScreen(MainActivity host, String title) {
        super(host);
        this.title = title;
    }

    @Override
    void build() {
        body.addView(ui.sectionTitle(title), ui.matchWrap());
        body.addView(ui.emptyState("القسم ده لسه تحت التنفيذ", R.drawable.ic_apps),
                ui.spaced(ui.matchWrap(), 16));
    }
}
