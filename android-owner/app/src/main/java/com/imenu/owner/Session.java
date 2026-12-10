package com.imenu.owner;

import android.content.Context;
import android.content.SharedPreferences;

/** Everything the app remembers between launches: session token and the venue it belongs to. */
public final class Session {
    static final String PREFS = "owner_session";
    private static final String KEY_TOKEN = "token";
    private static final String KEY_BASE = "api_base";
    private static final String KEY_VENUE_ID = "restaurant_id";
    private static final String KEY_VENUE_NAME = "restaurant_name";

    private final SharedPreferences preferences;

    public Session(Context context) {
        this.preferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public String token() {
        return preferences.getString(KEY_TOKEN, "");
    }

    public String apiBase() {
        String base = preferences.getString(KEY_BASE, "");
        return base == null || base.isEmpty() ? MainActivity.API_BASE : base;
    }

    /** The venue this phone is signed in to. Push and every write are scoped to it. */
    public String venueId() {
        return preferences.getString(KEY_VENUE_ID, "");
    }

    public String venueName() {
        return preferences.getString(KEY_VENUE_NAME, "");
    }

    public void saveBase(String base) {
        preferences.edit().putString(KEY_BASE, base).apply();
    }

    public void saveLogin(String token) {
        preferences.edit().putString(KEY_TOKEN, token == null ? "" : token).apply();
    }

    public void saveVenue(String id, String name) {
        preferences.edit()
                .putString(KEY_VENUE_ID, id == null ? "" : id)
                .putString(KEY_VENUE_NAME, name == null ? "" : name)
                .apply();
    }

    public void clear() {
        preferences.edit().remove(KEY_TOKEN).remove(KEY_VENUE_ID).remove(KEY_VENUE_NAME).apply();
    }

    SharedPreferences raw() {
        return preferences;
    }
}
