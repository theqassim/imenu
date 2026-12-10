"use strict";
// Owner push notifications are scoped to one venue.
//
// Three things used to let one venue's notification reach a phone signed in to
// another venue:
//   1. A device token is issued per app install, not per venue. The app only ever
//      added a binding when it signed in, so a phone that had been signed in to
//      venue A and later to venue B stayed bound to both rows.
//   2. The message carried no venue id, so the app had nothing to check.
//   3. The message used an FCM `notification` block, which Android displays by
//      itself when the app is in the background, without running app code.
//
// This module fixes 1 and 2 on the server: a device token is bound to exactly one
// venue (rebinding on sign-in drops every other venue's row), and every payload
// carries the restaurant id so the app can drop anything that is not its venue.

function fcmEndpoint(deviceToken) {
  return "fcm:" + String(deviceToken);
}

function createOwnerPush({ supabase, sendFirebasePush, webPush }) {
  if (!supabase) throw new Error("owner-push: supabase client is required");

  async function dropRow(id) {
    if (id === undefined || id === null) return;
    const { error } = await supabase.from("push_subscriptions").delete().eq("id", id);
    if (error) console.error("Failed to remove stale push subscription:", error.message);
  }

  // Bind this device to exactly one venue. Called on every sign-in and on every
  // app resume, so the binding follows whoever is signed in on the phone.
  async function bindDevice(restaurantId, deviceToken) {
    if (!restaurantId) throw new Error("restaurantId is required");
    if (!deviceToken) throw new Error("deviceToken is required");
    const endpoint = fcmEndpoint(deviceToken);

    // Drop this device's binding to any other venue before writing the new one.
    const cleared = await supabase
      .from("push_subscriptions")
      .delete()
      .eq("endpoint", endpoint)
      .neq("restaurant_id", restaurantId);
    if (cleared && cleared.error) throw cleared.error;

    const row = { restaurant_id: restaurantId, endpoint, p256dh: "fcm", auth: "fcm" };
    const { error } = await supabase
      .from("push_subscriptions")
      .upsert(row, { onConflict: "restaurant_id,endpoint" });
    if (!error) return { endpoint, restaurantId };

    // Some deployments created push_subscriptions before the composite unique
    // index existed; a plain insert still binds the device correctly there.
    const inserted = await supabase.from("push_subscriptions").insert(row);
    if (inserted.error) throw inserted.error;
    return { endpoint, restaurantId };
  }

  // Same rule for a browser subscription (the owner dashboard): one venue per
  // subscription, so switching venue in the same browser cannot leave the old
  // venue's notifications arriving.
  async function bindWebSubscription(restaurantId, endpoint, keys) {
    if (!restaurantId) throw new Error("restaurantId is required");
    if (!endpoint) throw new Error("endpoint is required");
    if (!keys || !keys.p256dh || !keys.auth) throw new Error("subscription keys are required");

    const cleared = await supabase
      .from("push_subscriptions")
      .delete()
      .eq("endpoint", endpoint)
      .neq("restaurant_id", restaurantId);
    if (cleared && cleared.error) throw cleared.error;

    const row = { restaurant_id: restaurantId, endpoint, p256dh: keys.p256dh, auth: keys.auth };
    const { error } = await supabase
      .from("push_subscriptions")
      .upsert(row, { onConflict: "restaurant_id,endpoint" });
    if (!error) return { endpoint, restaurantId };

    const inserted = await supabase.from("push_subscriptions").insert(row);
    if (inserted.error) throw inserted.error;
    return { endpoint, restaurantId };
  }

  // Remove this device's binding whatever venue it was on, so a sign-out cannot
  // leave a live row behind that keeps pushing to a signed-out phone.
  async function unbindDevice(deviceToken) {
    if (!deviceToken) throw new Error("deviceToken is required");
    const endpoint = fcmEndpoint(deviceToken);
    const { error } = await supabase.from("push_subscriptions").delete().eq("endpoint", endpoint);
    if (error) throw error;
    return { endpoint };
  }

  async function sendToRestaurant(restaurantId, payloadObj) {
    if (!restaurantId) return { recipients: 0, sent: 0 };
    const { data: subs, error } = await supabase
      .from("push_subscriptions")
      .select("*")
      .eq("restaurant_id", restaurantId);
    if (error) throw error;

    const list = subs || [];
    // The venue id travels with the message; the app refuses anything else.
    const payload = Object.assign({}, payloadObj, { restaurantId: String(restaurantId) });
    let sent = 0;

    await Promise.all(list.map(async (sub) => {
      if (String(sub.restaurant_id) !== String(restaurantId)) return;
      if (String(sub.endpoint).startsWith("fcm:")) {
        try {
          await sendFirebasePush(sub.endpoint.slice(4), payload);
          sent += 1;
        } catch (pushError) {
          if (pushError.code === "UNREGISTERED" || pushError.statusCode === 404) {
            await dropRow(sub.id);
          } else {
            console.error("Firebase push error:", pushError.message);
          }
        }
        return;
      }
      try {
        await webPush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify(payload),
        );
        sent += 1;
      } catch (pushError) {
        if (pushError.statusCode === 410 || pushError.statusCode === 404) {
          await dropRow(sub.id);
        } else {
          console.error("Push error:", pushError.message);
        }
      }
    }));

    return { recipients: list.length, sent };
  }

  return { bindDevice, bindWebSubscription, unbindDevice, sendToRestaurant };
}

module.exports = { createOwnerPush, fcmEndpoint };
