"use strict";
// Platform push: notifications for the super admin app, kept in their own table and
// stamped scope=platform.
//
// The owner app binds one device to one venue and drops anything that is not that
// venue. This is the mirror image: a super admin device is bound to the platform,
// carries no venue, and the app drops anything that is not scope=platform. Two
// separate tables, two separate payload stamps, so a venue notification can never
// reach a super admin phone and a platform one can never reach a venue phone.

function endpointFor(deviceToken) {
  return "fcm:" + String(deviceToken);
}

function createPlatformPush({ supabase, sendFirebasePush }) {
  if (!supabase) throw new Error("platform-push: supabase client is required");

  async function bindDevice(adminUserId, deviceToken, platform) {
    if (!deviceToken) throw new Error("deviceToken is required");
    const row = {
      endpoint: endpointFor(deviceToken),
      admin_user_id: adminUserId || null,
      platform: platform || "android",
    };
    const { error } = await supabase
      .from("platform_push_subscriptions")
      .upsert(row, { onConflict: "endpoint" });
    if (error) throw error;
    return row.endpoint;
  }

  async function unbindDevice(deviceToken) {
    if (!deviceToken) throw new Error("deviceToken is required");
    const { error } = await supabase
      .from("platform_push_subscriptions")
      .delete()
      .eq("endpoint", endpointFor(deviceToken));
    if (error) throw error;
  }

  async function tokens() {
    const { data, error } = await supabase
      .from("platform_push_subscriptions")
      .select("endpoint");
    if (error) throw error;
    return (data || [])
      .map((row) => String(row.endpoint || "").replace(/^fcm:/, ""))
      .filter((token) => token.length > 0);
  }

  async function sendToPlatform(payload) {
    let list = [];
    try {
      list = await tokens();
    } catch (error) {
      console.error("platform push: could not read devices:", error.message);
      return { recipients: 0, sent: 0 };
    }
    let sent = 0;
    for (const token of list) {
      try {
        await sendFirebasePush(token, { ...payload, scope: "platform" });
        sent += 1;
      } catch (error) {
        console.error("platform push failed:", error.message);
        // A token Firebase no longer knows about is dead weight; drop it.
        if (error.code === "UNREGISTERED" || error.statusCode === 404) {
          try {
            await unbindDevice(token);
          } catch (_) {
          }
        }
      }
    }
    return { recipients: list.length, sent };
  }

  return { bindDevice, unbindDevice, sendToPlatform };
}

module.exports = { createPlatformPush };
