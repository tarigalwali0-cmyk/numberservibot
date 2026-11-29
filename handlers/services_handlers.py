import logging
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import ContextTypes, ConversationHandler
from database.db import db
from config import ADMIN_ID

logger = logging.getLogger(__name__)

WAITING_FOR_ORDER_LINK = 1
WAITING_FOR_ORDER_QTY = 2

async def categories_menu_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()

    categories = db.get_categories()
    if not categories:
        await query.edit_message_text("لا توجد أقسام متاحة حالياً.")
        return

    text = (
        "🛍️ **الأقسام والخدمات المتوفرة:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "اختر الفئة أو القسم الذي تريده لعرض قائمة الخدمات والأسعار:"
    )

    buttons = []
    for cat in categories:
        buttons.append([InlineKeyboardButton(f"{cat['icon']} {cat['name']}", callback_data=f"cat_{cat['id']}")])
    buttons.append([InlineKeyboardButton("🔙 العودة للقائمة الرئيسية", callback_data="main_menu")])

    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(buttons), parse_mode="Markdown")

async def category_detail_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()

    cat_id = int(query.data.replace("cat_", ""))
    category = db.get_category_by_id(cat_id)
    services = db.get_services_by_category(cat_id)

    if not category:
        await query.edit_message_text("القسم غير موجود.")
        return

    text = (
        f"📂 **قسم: {category['icon']} {category['name']}**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        "اختر الخدمة المطلوبة لعرض التفاصيل وتأكيد الطلب:"
    )

    buttons = []
    for svc in services:
        buttons.append([
            InlineKeyboardButton(f"{svc['name']} — ${svc['price']:.2f}", callback_data=f"svc_{svc['id']}")
        ])
    buttons.append([InlineKeyboardButton("🔙 العودة للأقسام", callback_data="categories_menu")])

    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(buttons), parse_mode="Markdown")

async def service_detail_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()

    svc_id = int(query.data.replace("svc_", ""))
    service = db.get_service_by_id(svc_id)
    if not service:
        await query.edit_message_text("الخدمة غير متوفرة.")
        return

    user = update.effective_user
    db_user = db.get_user(user.id)
    current_balance = db_user["balance"] if db_user else 0.0

    text = (
        f"🏷️ **الخدمة:** {service['name']}\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"📝 **الوصف:** {service['description'] or 'تنفيذ تلقائي وسريع'}\n"
        f"💰 **السعر:** `${service['price']:.2f}`\n"
        f"📊 **الحد الأدنى / الأقصى:** `{service['min_amount']}` — `{service['max_amount']}`\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"💵 **رصيدك الحالي:** `${current_balance:.2f}`\n\n"
    )

    if current_balance < service["price"]:
        text += "⚠️ **تنبيه:** رصيدك الحالي أقل من سعر هذه الخدمة. يرجى شحن الرصيد أولاً لتتمكن من إتمام الطلب."
        keyboard = [
            [InlineKeyboardButton("💳 شحن الرصيد الآن", callback_data="deposit_menu")],
            [InlineKeyboardButton("🔙 العودة للخدمات", callback_data=f"cat_{service['category_id']}")]
        ]
    else:
        text += "اضغط على «تأكيد وطلب الخدمة» للمتابعة وإدخال الرابط أو المعرف المطلوب."
        keyboard = [
            [InlineKeyboardButton("⚡ تأكيد وطلب الخدمة الآن", callback_data=f"order_start_{service['id']}")],
            [InlineKeyboardButton("🔙 العودة للخدمات", callback_data=f"cat_{service['category_id']}")]
        ]

    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def order_start_step(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()

    svc_id = int(query.data.replace("order_start_", ""))
    service = db.get_service_by_id(svc_id)
    if not service:
        await query.message.reply_text("الخدمة غير موجودة.")
        return ConversationHandler.END

    user = update.effective_user
    db_user = db.get_user(user.id)
    if not db_user or db_user["balance"] < service["price"]:
        await query.message.reply_text("⚠️ عذراً، رصيدك غير كافٍ. يرجى شحن الرصيد أولاً.")
        return ConversationHandler.END

    # Automatic execution for SMS numbers via Hero-SMS
    if service.get("api_type") == "sms":
        from services.sms_service import sms_client
        api_key = sms_client.get_api_key()
        if not api_key:
            await query.message.reply_text(
                "⚠️ مزود خدمة الأرقام (Hero-SMS) قيد التجهيز من قبل الإدارة حالياً.\n"
                "يرجى التواصل مع الدعم الفني أو المحاولة لاحقاً."
            )
            return ConversationHandler.END

        # Determine service code (wa for WhatsApp, tg for Telegram, etc.)
        svc_name_lower = service["name"].lower()
        sms_code = "tg" if ("تليجرام" in service["name"] or "telegram" in svc_name_lower) else "wa"
        
        # Country mapping: 0 (Russia), 12 (USA), 16 (UK), etc.
        country_code = "0"
        if "أمريكي" in service["name"] or "usa" in svc_name_lower:
            country_code = "187" # or 12
        elif "بريطاني" in service["name"] or "uk" in svc_name_lower:
            country_code = "16"

        wait_msg = await query.message.reply_text("⏳ جاري الاتصال بموقع Hero-SMS وحجز الرقم الافتراضي...")
        number_data = await sms_client.get_number(service=sms_code, country=country_code)

        if not number_data or "id" not in number_data:
            await wait_msg.edit_text(
                "⚠️ نعتذر، لا تتوفر أرقام شاغرة لهذه الدولة حالياً في Hero-SMS.\n"
                "لم يتم خصم أي رصيد من حسابك. يرجى تجربة دولة أخرى أو المحاولة بعد قليل."
            )
            return ConversationHandler.END

        activation_id = number_data["id"]
        phone_number = number_data["phone"]

        # Deduct balance atomically
        order_id = db.create_order(
            user_id=user.id,
            service_id=svc_id,
            target_link=f"+{phone_number} (Act: {activation_id})",
            quantity=1,
            cost=service["price"]
        )

        db_user_after = db.get_user(user.id)
        rem_bal = db_user_after["balance"] if db_user_after else 0.0

        phone_text = (
            "📱 **تم استخراج الرقم بنجاح من Hero-SMS!**\n"
            "━━━━━━━━━━━━━━━━━━\n"
            f"🔢 **رقم الطلب:** `#{order_id}`\n"
            f"📞 **الرقم:** `+{phone_number}` (اضغط لنسخه)\n"
            f"🏷️ **الخدمة:** {service['name']}\n"
            f"💰 **المبلغ المخصوم:** `${service['price']:.2f}` (المتبقي: `${rem_bal:.2f}`)\n"
            "⏱️ **مهلة الاستلام:** 20 دقيقة\n"
            "━━━━━━━━━━━━━━━━━━\n"
            "⏳ **كود التفعيل (SMS):** `بانتظار وصول الكود...`\n\n"
            "💡 أدخل الرقم في التطبيق، ثم اضغط على زر **«🔄 فحص كود التفعيل»** أدناه فور إرسال الكود."
        )

        keyboard = [
            [InlineKeyboardButton("🔄 فحص كود التفعيل الآن", callback_data=f"chk_sms_{activation_id}_{order_id}")],
            [InlineKeyboardButton("❌ إلغاء واسترداد الرصيد", callback_data=f"cncl_sms_{activation_id}_{order_id}")]
        ]
        await wait_msg.edit_text(text=phone_text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")
        return ConversationHandler.END

    context.user_data["order_service_id"] = svc_id
    context.user_data["order_cost"] = service["price"]

    msg = (
        f"📝 **إتمام طلب: {service['name']}**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        "أرسل الآن **الرابط** أو **المعرف** أو **الـ ID** المستهدف لتنفيذ الخدمة عليه (مثال: رابط الحساب، ID الحساب، أو رقم الهاتف):\n\n"
        "⚠️ لإلغاء الطلب أرسل /cancel"
    )
    await query.message.reply_text(msg, parse_mode="Markdown")
    return WAITING_FOR_ORDER_LINK

async def receive_order_link(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    user = update.effective_user
    target_link = update.message.text.strip()
    svc_id = context.user_data.get("order_service_id")
    service = db.get_service_by_id(svc_id) if svc_id else None

    if not service:
        await update.message.reply_text("حدث خطأ في الطلب. يرجى المحاولة لاحقاً.")
        context.user_data.clear()
        return ConversationHandler.END

    context.user_data["order_target_link"] = target_link

    # Check if service accepts custom quantity
    if service["max_amount"] > service["min_amount"]:
        msg = (
            f"🔢 **تحديد كمية الطلبية:**\n"
            f"━━━━━━━━━━━━━━━━━━\n"
            f"🏷️ **الخدمة:** {service['name']}\n"
            f"🎯 **الرابط المدخل:** `{target_link}`\n"
            f"📊 **الحد الأدنى:** `{service['min_amount']}` | **الحد الأقصى:** `{service['max_amount']}`\n"
            f"💰 **سعر كل {service['min_amount']}:** `${service['price']:.2f}`\n\n"
            "أرسل الآن **العدد/الكمية المطلوبة** (مثال: `500` أو `1000`):\n\n"
            "⚠️ لإلغاء الطلب أرسل /cancel"
        )
        await update.message.reply_text(msg, parse_mode="Markdown")
        return WAITING_FOR_ORDER_QTY

    # Fixed single quantity
    return await _execute_order_creation(update, context, target_link, service["min_amount"], service["price"])

async def receive_order_qty(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    user = update.effective_user
    raw_qty = update.message.text.strip()

    if not raw_qty.isdigit():
        await update.message.reply_text("⚠️ يرجى إدخال رقم صحيح للكمية.")
        return WAITING_FOR_ORDER_QTY

    qty = int(raw_qty)
    svc_id = context.user_data.get("order_service_id")
    target_link = context.user_data.get("order_target_link")
    service = db.get_service_by_id(svc_id) if svc_id else None

    if not service or not target_link:
        await update.message.reply_text("حدث خطأ في بيانات الطلب.")
        context.user_data.clear()
        return ConversationHandler.END

    if qty < service["min_amount"] or qty > service["max_amount"]:
        await update.message.reply_text(
            f"⚠️ الكمية المدخلة خارج الحدود المسموحة!\n"
            f"الحد الأدنى: `{service['min_amount']}` | الحد الأقصى: `{service['max_amount']}`\n\n"
            "يرجى إرسال كمية صالحة:"
        )
        return WAITING_FOR_ORDER_QTY

    # Calculate proportional cost based on quantity
    unit_rate = service["price"] / float(service["min_amount"])
    total_cost = round(unit_rate * qty, 2)
    if total_cost < 0.01:
        total_cost = 0.01

    db_user = db.get_user(user.id)
    if not db_user or db_user["balance"] < total_cost:
        await update.message.reply_text(
            f"⚠️ **رصيدك غير كافٍ!**\n\n"
            f"💰 تكلفة كمية `{qty}` المطلوبة هي: `${total_cost:.2f}`\n"
            f"💵 رصيدك المتاح: `${db_user['balance']:.2f}`\n\n"
            "يرجى تقليل الكمية أو شحن الرصيد من القائمة الرئيسية أولاً."
        )
        context.user_data.clear()
        return ConversationHandler.END

    return await _execute_order_creation(update, context, target_link, qty, total_cost)

async def _execute_order_creation(update: Update, context: ContextTypes.DEFAULT_TYPE, target_link: str, quantity: int, cost: float) -> int:
    user = update.effective_user
    svc_id = context.user_data.get("order_service_id")
    service = db.get_service_by_id(svc_id) if svc_id else None

    if not service:
        await update.message.reply_text("حدث خطأ في الخدمة.")
        context.user_data.clear()
        return ConversationHandler.END

    # Create atomic order & balance deduction
    order_id = db.create_order(
        user_id=user.id,
        service_id=svc_id,
        target_link=target_link,
        quantity=quantity,
        cost=cost
    )

    if not order_id:
        await update.message.reply_text("⚠️ فشل تنفيذ الطلب: رصيدك غير كافٍ أو حدث خطأ في العملية.")
        context.user_data.clear()
        return ConversationHandler.END

    # Automatic SMM order submission via JustAnotherPanel
    external_order_id = None
    if service.get("api_type") == "smm":
        from services.smm_service import smm_client
        if smm_client.get_api_key():
            jap_service_id = service.get("api_service_id") or "1"
            external_order_id = await smm_client.add_order(
                service_id=jap_service_id,
                link=target_link,
                quantity=quantity
            )

    db_user = db.get_user(user.id)
    remaining_balance = db_user["balance"] if db_user else 0.0

    success_text = (
        f"✅ **تم تسجيل وتأكيد طلبك بنجاح!**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"🔢 **رقم الطلب:** `#{order_id}`\n"
        f"🏷️ **الخدمة:** {service['name']}\n"
        f"🎯 **الرابط / المعرف:** `{target_link}`\n"
        f"📊 **الكمية المطلوبة:** `{quantity}`\n"
        f"💰 **المبلغ المخصوم:** `${cost:.2f}`\n"
        f"💵 **الرصيد المتبقي في محفظتك:** `${remaining_balance:.2f}`\n"
    )

    if external_order_id:
        success_text += (
            f"━━━━━━━━━━━━━━━━━━\n"
            f"🌐 **سيرفر JustAnotherPanel:** تم الإرسال بنجاح!\n"
            f"🆔 **معرف الطلب العالمي:** `#{external_order_id}`\n"
            f"⚡ سيبدأ التنفيذ تلقائياً خلال دقائق.\n"
        )
    else:
        success_text += "⚡ الطلب الآن قيد التنفيذ، ويمكنك متابعة حالته في أي وقت من قائمة «طلباتي الأخيرة».\n"

    await update.message.reply_text(success_text, parse_mode="Markdown")

    # Notify Admin of the new order
    admin_msg = (
        f"📦 **طلب خدمة جديد وارد!**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"🔢 **رقم الطلب:** `#{order_id}`\n"
        f"👤 **المستخدم:** {user.first_name} (`{user.id}`)\n"
        f"🏷️ **الخدمة:** {service['name']}\n"
        f"🎯 **الرابط:** `{target_link}`\n"
        f"📊 **الكمية:** `{quantity}`\n"
        f"💰 **القيمة:** `${cost:.2f}`\n"
        f"📌 **النوع:** `{service['api_type']}`"
    )
    if external_order_id:
        admin_msg += f"\n🌐 **JAP Order ID:** `#{external_order_id}`"

    try:
        await context.bot.send_message(chat_id=ADMIN_ID, text=admin_msg, parse_mode="Markdown")
    except Exception as e:
        logger.error(f"Error notifying admin for order #{order_id}: {e}")

    context.user_data.clear()
    return ConversationHandler.END

async def cancel_order(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    context.user_data.clear()
    await update.message.reply_text("تم إلغاء الطلب.")
    return ConversationHandler.END

# ----------------- Hero-SMS Active Order Callbacks -----------------
async def check_sms_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer("جاري فحص كود التفعيل من Hero-SMS...")

    parts = query.data.replace("chk_sms_", "").split("_")
    activation_id = parts[0]
    order_id = int(parts[1])

    from services.sms_service import sms_client
    res = await sms_client.get_status_and_code(activation_id)

    if res.get("status") == "ok":
        code = res["code"]
        # Mark SMS activation completed on Hero-SMS
        await sms_client.set_status(activation_id, 6)
        
        await query.message.reply_text(
            f"🎉 **وصل كود التفعيل بنجاح!**\n"
            f"━━━━━━━━━━━━━━━━━━\n"
            f"🔢 **الكود:** `{code}` (اضغط لنسخ الكود)\n"
            f"🔢 **رقم الطلب:** `#{order_id}`\n\n"
            f"تم إكمال التفعيل وإغلاق العملية بنجاح. شكراً لاستخدامك خدمات نمبر!",
            parse_mode="Markdown"
        )
    elif res.get("status") == "cancelled":
        await query.answer("⚠️ تم إلغاء هذا الرقم مسبقاً.", show_alert=True)
    else:
        await query.answer("⏳ لم يصل الكود بعد! يرجى الانتظار والمحاولة مجدداً.", show_alert=True)

async def cancel_sms_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    user = update.effective_user

    parts = query.data.replace("cncl_sms_", "").split("_")
    activation_id = parts[0]
    order_id = int(parts[1])

    from services.sms_service import sms_client
    # Cancel on Hero-SMS (status=8 cancels and refunds on provider)
    success = await sms_client.set_status(activation_id, 8)

    # Find the order cost to refund to user
    orders = db.get_user_orders(user.id, limit=20)
    order_to_refund = next((o for o in orders if o["id"] == order_id), None)
    refund_amount = order_to_refund["cost"] if order_to_refund else 0.0

    if refund_amount > 0:
        db.update_balance(user.id, refund_amount)

    db_user = db.get_user(user.id)
    new_bal = db_user["balance"] if db_user else 0.0

    await query.answer("✅ تم إلغاء الرقم واسترداد الرصيد إلى محفظتك بنجاح!", show_alert=True)
    await query.edit_message_text(
        f"❌ **تم إلغاء طلب الرقم رقم #{order_id} بنجاح!**\n\n"
        f"💰 **المبلغ المسترد لمحفظتك:** `${refund_amount:.2f}`\n"
        f"💵 **رصيدك الحالي:** `${new_bal:.2f}`\n\n"
        "يمكنك طلب رقم جديد في أي وقت من قائمة الخدمات.",
        parse_mode="Markdown"
    )

