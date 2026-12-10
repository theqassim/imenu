package com.imenu.owner;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.text.InputType;
import android.text.Spannable;
import android.text.SpannableString;
import android.text.style.ForegroundColorSpan;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.util.Locale;

/** The app's look: colours, fonts and the small set of views every screen is built from. */
public final class Ui {
    public static final int PRIMARY = 0xFF5B3DF5;
    public static final int VIOLET = 0xFF8B5CF6;
    public static final int DEEP = 0xFF1B1062;
    public static final int GOLD = 0xFFFFB020;
    public static final int INK = 0xFF14122B;
    public static final int MUTED = 0xFF6B6A85;
    public static final int PAGE = 0xFFF4F2FC;
    public static final int LINE = 0xFFE9E6F7;
    public static final int FIELD = 0xFFF7F5FE;
    public static final int TINT = 0xFFEFEBFF;
    public static final int DANGER = 0xFFE11D48;
    public static final int DANGER_TINT = 0xFFFFE8EE;
    public static final int SUCCESS = 0xFF16A34A;
    public static final int SUCCESS_TINT = 0xFFE3F8EA;
    public static final int WARN = 0xFF8A5A00;
    public static final int WARN_TINT = 0xFFFFF1CC;
    public static final int WHITE = Color.WHITE;
    private static final int[][] AVATARS = {
            {0xFF6D4AFF, 0xFF9B7BFF}, {0xFFFF6B4A, 0xFFFFB347}, {0xFF0EA5A0, 0xFF34D3C4},
            {0xFFE0398F, 0xFFFF7BB6}, {0xFF2F6BFF, 0xFF5CA0FF}};

    private final Activity host;
    private Typeface fontRegular = Typeface.DEFAULT;
    private Typeface fontMedium = Typeface.DEFAULT;
    private Typeface fontBold = Typeface.DEFAULT_BOLD;
    private Typeface fontExtra = Typeface.DEFAULT_BOLD;

    public Ui(Activity host) {
        this.host = host;
        loadFonts();
    }

    public Activity host() {
        return host;
    }

    public Typeface extra() {
        return fontExtra;
    }

    private void loadFonts() {
        try {
            fontRegular = host.getResources().getFont(R.font.tajawal_regular);
            fontMedium = host.getResources().getFont(R.font.tajawal_medium);
            fontBold = host.getResources().getFont(R.font.tajawal_bold);
            fontExtra = host.getResources().getFont(R.font.tajawal_extrabold);
        } catch (RuntimeException exception) {
            Log.e("iMenuOwner", "Could not load Tajawal fonts", exception);
        }
    }

    public GradientDrawable round(int color, float radiusDp) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dpf(radiusDp));
        return drawable;
    }

    public Drawable icon(int resource, int color) {
        Drawable drawable = host.getDrawable(resource).mutate();
        drawable.setTint(color);
        return drawable;
    }

    public void tintShadow(View view, int color) {
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            view.setOutlineAmbientShadowColor(color);
            view.setOutlineSpotShadowColor(color);
        }
    }

    public void makePressable(View view, int fill, int stroke, float radiusDp) {
        GradientDrawable background = round(fill, radiusDp);
        if (stroke != 0) background.setStroke(dp(1), stroke);
        view.setBackground(new RippleDrawable(ColorStateList.valueOf(0x225B3DF5), background,
                round(Color.BLACK, radiusDp)));
        view.setClickable(true);
    }

    public LinearLayout card() {
        LinearLayout card = new LinearLayout(host);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16), dp(16), dp(16), dp(16));
        GradientDrawable background = round(WHITE, 22);
        background.setStroke(dp(1), LINE);
        card.setBackground(background);
        card.setElevation(dpf(3));
        tintShadow(card, PRIMARY);
        return card;
    }

    public LinearLayout dialogForm() {
        LinearLayout form = new LinearLayout(host);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(22), dp(10), dp(22), dp(6));
        form.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        return form;
    }

    public EditText input(String hint, int inputType) {
        EditText edit = new EditText(host);
        edit.setSingleLine(inputType != (InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE));
        edit.setHint(hint);
        edit.setInputType(inputType);
        edit.setTextSize(15);
        edit.setTypeface(fontMedium);
        edit.setTextColor(INK);
        edit.setHintTextColor(0xFF9A98B5);
        edit.setPadding(dp(14), dp(13), dp(14), dp(13));
        edit.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        StateListDrawable background = new StateListDrawable();
        background.addState(new int[]{android.R.attr.state_focused}, fieldBackground(PRIMARY, 2));
        background.addState(new int[]{}, fieldBackground(LINE, 1));
        edit.setBackground(background);
        edit.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        return edit;
    }

    public GradientDrawable fieldBackground(int stroke, int widthDp) {
        GradientDrawable drawable = round(FIELD, 14);
        drawable.setStroke(dp(widthDp), stroke);
        return drawable;
    }

    public TextView text(String value, int size, int color, boolean bold) {
        TextView text = new TextView(host);
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(color);
        text.setTypeface(bold ? fontBold : fontRegular);
        text.setGravity(Gravity.START);
        text.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        return text;
    }

    public TextView stars(int filled, int sizeSp) {
        int count = Math.max(0, Math.min(5, filled));
        SpannableString value = new SpannableString("★★★★★");
        if (count > 0) {
            value.setSpan(new ForegroundColorSpan(GOLD), 0, count, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        if (count < 5) {
            value.setSpan(new ForegroundColorSpan(0xFFDDD9EE), count, 5, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        TextView view = new TextView(host);
        view.setText(value);
        view.setTextSize(sizeSp);
        view.setLetterSpacing(0.08f);
        view.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        return view;
    }

    public View sectionTitle(String value) {
        LinearLayout row = new LinearLayout(host);
        row.setGravity(Gravity.CENTER_VERTICAL);
        View accent = new View(host);
        GradientDrawable accentBg = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{VIOLET, PRIMARY});
        accentBg.setCornerRadius(dpf(3));
        accent.setBackground(accentBg);
        row.addView(accent, new LinearLayout.LayoutParams(dp(5), dp(22)));
        TextView title = text(value, 18, INK, true);
        title.setTypeface(fontExtra);
        LinearLayout.LayoutParams titleParams = wrapContent();
        titleParams.setMarginStart(dp(10));
        row.addView(title, titleParams);
        return row;
    }

    public View emptyState(String value, int iconRes) {
        LinearLayout box = new LinearLayout(host);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(20), dp(30), dp(20), dp(30));
        GradientDrawable background = round(WHITE, 22);
        background.setStroke(dp(1), LINE);
        box.setBackground(background);
        box.addView(iconCircle(iconRes, PRIMARY, TINT, 60, 16), new LinearLayout.LayoutParams(dp(60), dp(60)));
        TextView message = text(value, 14, MUTED, false);
        message.setGravity(Gravity.CENTER);
        message.setLineSpacing(0, 1.15f);
        box.addView(message, spaced(matchWrap(), 14));
        return box;
    }

    public View banner(String value) {
        LinearLayout box = new LinearLayout(host);
        box.setGravity(Gravity.CENTER_VERTICAL);
        box.setPadding(dp(14), dp(12), dp(14), dp(12));
        box.setBackground(round(WARN_TINT, 16));
        TextView message = text(value, 13, WARN, true);
        message.setLineSpacing(0, 1.15f);
        box.addView(message, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        return box;
    }

    public TextView chip(String value, int background, int color) {
        TextView chip = text(value, 11, color, true);
        chip.setGravity(Gravity.CENTER);
        chip.setPadding(dp(10), dp(4), dp(10), dp(4));
        chip.setBackground(round(background, 11));
        return chip;
    }

    public LinearLayout pill(int iconRes, String label, int color, int background) {
        LinearLayout pill = new LinearLayout(host);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setPadding(dp(12), dp(8), dp(14), dp(8));
        makePressable(pill, background, 0, 14);
        ImageView glyph = new ImageView(host);
        glyph.setImageDrawable(icon(iconRes, color));
        pill.addView(glyph, new LinearLayout.LayoutParams(dp(16), dp(16)));
        TextView caption = text(label, 13, color, true);
        LinearLayout.LayoutParams captionParams = wrapContent();
        captionParams.setMarginStart(dp(8));
        pill.addView(caption, captionParams);
        return pill;
    }

    public ImageView iconCircle(int iconRes, int tint, int background, int sizeDp, int paddingDp) {
        ImageView view = new ImageView(host);
        view.setImageDrawable(icon(iconRes, tint));
        view.setScaleType(ImageView.ScaleType.FIT_CENTER);
        view.setPadding(dp(paddingDp), dp(paddingDp), dp(paddingDp), dp(paddingDp));
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(background);
        GradientDrawable mask = new GradientDrawable();
        mask.setShape(GradientDrawable.OVAL);
        mask.setColor(Color.BLACK);
        view.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), circle, mask));
        return view;
    }

    public TextView avatar(String name, int sizeDp, boolean circle) {
        String trimmed = name == null ? "" : name.trim();
        String initial = trimmed.isEmpty() ? "؟"
                : trimmed.substring(0, trimmed.offsetByCodePoints(0, 1)).toUpperCase(Locale.ROOT);
        int[] colors = AVATARS[Math.abs(trimmed.hashCode() % AVATARS.length)];
        GradientDrawable background = new GradientDrawable(GradientDrawable.Orientation.TL_BR, colors);
        if (circle) background.setShape(GradientDrawable.OVAL);
        else background.setCornerRadius(dpf(sizeDp * 0.32f));
        TextView view = text(initial, sizeDp >= 50 ? 22 : 19, WHITE, true);
        view.setTypeface(fontExtra);
        view.setGravity(Gravity.CENTER);
        view.setBackground(background);
        return view;
    }

    public Button newButton(String value, int textColor, int textSize) {
        Button button = new Button(host) {
            @Override
            public void setEnabled(boolean enabled) {
                super.setEnabled(enabled);
                setAlpha(enabled ? 1f : 0.65f);
            }
        };
        button.setText(value);
        button.setTextColor(textColor);
        button.setTextSize(textSize);
        button.setTypeface(fontBold);
        button.setAllCaps(false);
        button.setStateListAnimator(null);
        button.setMinHeight(0);
        button.setMinimumHeight(0);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        return button;
    }

    public Button button(String value) {
        Button button = newButton(value, WHITE, 16);
        button.setPadding(dp(20), dp(15), dp(20), dp(15));
        GradientDrawable background = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
                new int[]{PRIMARY, VIOLET});
        background.setCornerRadius(dpf(18));
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x44FFFFFF), background,
                round(Color.BLACK, 18)));
        button.setElevation(dpf(5));
        tintShadow(button, PRIMARY);
        return button;
    }

    public Button iconButton(String value, int iconRes) {
        Button button = button(value);
        Drawable glyph = icon(iconRes, WHITE);
        glyph.setBounds(0, 0, dp(20), dp(20));
        button.setCompoundDrawablesRelative(glyph, null, null, null);
        button.setCompoundDrawablePadding(dp(8));
        return button;
    }

    public Button smallButton(String value, int iconRes) {
        Button button = newButton(value, PRIMARY, 13);
        button.setPadding(dp(14), dp(9), dp(16), dp(9));
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x225B3DF5), round(TINT, 14),
                round(Color.BLACK, 14)));
        if (iconRes != 0) {
            Drawable glyph = icon(iconRes, PRIMARY);
            glyph.setBounds(0, 0, dp(18), dp(18));
            button.setCompoundDrawablesRelative(glyph, null, null, null);
            button.setCompoundDrawablePadding(dp(8));
        }
        return button;
    }

    public LinearLayout.LayoutParams matchWrap() {
        return new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    public LinearLayout.LayoutParams wrapContent() {
        return new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    public LinearLayout.LayoutParams spaced(LinearLayout.LayoutParams params, int topDp) {
        params.topMargin = dp(topDp);
        return params;
    }

    public int dp(int value) {
        return Math.round(value * host.getResources().getDisplayMetrics().density);
    }

    public float dpf(float value) {
        return value * host.getResources().getDisplayMetrics().density;
    }

    public AlertDialog.Builder dialog() {
        return new AlertDialog.Builder(host);
    }

    public void showDialog(AlertDialog dialog) {
        if (host.isFinishing()) return;
        dialog.show();
    }

    public void toast(String message) {
        host.runOnUiThread(() -> Toast.makeText(host, message, Toast.LENGTH_LONG).show());
    }
}
