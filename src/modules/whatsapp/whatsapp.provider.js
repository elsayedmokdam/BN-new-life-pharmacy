// Official Meta WhatsApp Cloud API adapter (UD-07) with test outbox & dev console preview.
import {
  NODE_ENV,
  WHATSAPP_API_TOKEN,
  WHATSAPP_API_VERSION,
  WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_PROVIDER,
} from "../../config.js";

export const whatsappOutbox = [];

export const sendWhatsAppMessage = async ({
  toPhone,
  templateName = "newlife_alert",
  bodyText,
  languageCode = "ar",
}) => {
  const cleanPhone = String(toPhone ?? "").replace(/[^\d]/g, "");
  if (!cleanPhone) {
    throw new Error("WhatsApp recipient phone number is required");
  }

  if (NODE_ENV === "test") {
    const entry = {
      toPhone: cleanPhone,
      templateName,
      bodyText,
      languageCode,
      sentAt: new Date().toISOString(),
    };
    whatsappOutbox.push(entry);
    return { delivered: true, provider: "test-outbox", ...entry };
  }

  if (
    WHATSAPP_PROVIDER === "meta" &&
    WHATSAPP_API_TOKEN &&
    WHATSAPP_PHONE_NUMBER_ID
  ) {
    const url = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${WHATSAPP_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: cleanPhone,
        type: "text",
        text: { body: bodyText },
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      throw new Error(`Meta WhatsApp API error (${res.status}): ${err.slice(0, 200)}`);
    }
    const data = await res.json();
    return {
      delivered: true,
      provider: "meta-cloud-api",
      messageId: data?.messages?.[0]?.id,
    };
  }

  console.log(`\n[DEV WHATSAPP] to=${cleanPhone} template=${templateName}\n${bodyText}\n`);
  return {
    delivered: true,
    provider: "dev-console",
    toPhone: cleanPhone,
    bodyText,
  };
};
