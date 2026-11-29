import logging
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import ContextTypes, ConversationHandler
from database.db import db
from config import ADMIN_ID

logger = logging.getLogger(__name__)

WAITING_FOR_BROADCAST_TEXT = 1
WAITING_FOR_BALANCE_INPUT = 2
WAITING_FOR_WELCOME_TEXT = 3
WAITING_FOR_CATEGORY_NAME = 4
WAITING_FOR_SERVICE_DATA = 5
WAITING_FOR_SERVICE_PRICE = 6
WAITING_FOR_PAYMENT_DETAILS = 7
WAITING_FOR_USER_LOOKUP = 8
WAITING_FOR_HEROSMS_KEY = 9
WAITING_FOR_JAP_KEY = 10
WAITING_FOR_SUB_TEXT = 11
WAITING_FOR_DEPOSIT_TEXT = 12
WAITING_FOR_SUPPORT_TEXT = 13
WAITING_FOR_REFERRAL_TEXT = 14
WAITING_FOR_REWARD_VALUE = 15
WAITING_FOR_CHANNEL_DATA = 16

async def admin_dashboard_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    user = update.effective_user

    if user.id != ADMIN_ID:
        if query:
            await query.answer("⛔ ليس لديك صلاحية الوصول لهذه اللوحة.", show_alert=True)
        return

    if query:
        await query.answer()

    stats = db.get_total_stats()

    text = (
        "⚙️ **لوحة تحكم الإدارة العليا (Admin Dashboard):**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"👥 **إجمالي المستخدمين:** `{stats['total_users']}` مستخدم\n"
        f"📦 **إجمالي الطلبات:** `{stats['total_orders']}` طلب\n"
        f"💵 **حجم مبيعات الخدمات:** `${stats['orders_volume']:.2f}`\n"
        f"💳 **طلبات الشحن المقبولة:** `{stats['approved_deposits']}` طلب\n"
        f"💰 **إجمالي مبالغ الإيداعات:** `${stats['deposits_volume']:.2f}`\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "اختر الإجراء المطلوب تنفيذه:"
    )

    keyboard = [
        [
            InlineKeyboardButton("📁 إدارة الأقسام", callback_data="adm_manage_cats"),
            InlineKeyboardButton("🏷️ إدارة الخدمات والأسعار", callback_data="adm_manage_services")
        ],
        [
            InlineKeyboardButton("💳 بيانات طرق الدفع", callback_data="adm_manage_payments"),
            InlineKeyboardButton("📝 نصوص ورسائل البوت", callback_data="adm_manage_texts")
        ],
        [
            InlineKeyboardButton("🔍 استعلام وإدارة مستخدم", callback_data="adm_start_lookup_user"),
            InlineKeyboardButton("💰 تعديل رصيد مستخدم", callback_data="adm_start_edit_bal")
        ],
        [
            InlineKeyboardButton("🔌 مزود الأرقام (Hero-SMS)", callback_data="adm_herosms_menu"),
            InlineKeyboardButton("🚀 مزود السوشيال (JustAnotherPanel)", callback_data="adm_jap_menu")
        ],
        [
            InlineKeyboardButton("📢 إذاعة عامة (Broadcast)", callback_data="adm_start_broadcast"),
            InlineKeyboardButton("🔗 قنوات الاشتراك الإجباري", callback_data="adm_manage_channels")
        ],
        [InlineKeyboardButton("🔙 العودة للقائمة الرئيسية", callback_data="main_menu")]
    ]

    if query:
        await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")
    else:
        await update.message.reply_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def approve_deposit_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    user = update.effective_user
    if user.id != ADMIN_ID:
        await query.answer("غير مصرح لك.", show_alert=True)
        return

    deposit_id = int(query.data.replace("adm_appr_dep_", ""))
    dep = db.approve_deposit(deposit_id)

    if not dep:
        await query.answer("هذا الطلب تمت معالجته مسبقاً أو غير موجود.", show_alert=True)
        return

    await query.answer("✅ تم قبول الطلب وإيداع الرصيد بنجاح!", show_alert=True)
    await query.edit_message_caption(
        caption=f"{query.message.caption}\n\n━━━━━━━━━━━━━━━━━━\n✅ **تمت الموافقة وإيداع `${dep['amount']:.2f}` بنجاح في حساب المستخدم!**",
        parse_mode="Markdown"
    )

    user_data = db.get_user(dep["user_id"])
    new_bal = user_data["balance"] if user_data else 0.0
    try:
        await context.bot.send_message(
            chat_id=dep["user_id"],
            text=(
                f"🎉 **مبروك! تم تأكيد إيداع رصيدك بنجاح!**\n"
                f"━━━━━━━━━━━━━━━━━━\n"
                f"🔢 **رقم طلب الشحن:** `#{deposit_id}`\n"
                f"💰 **المبلغ المضاف:** `${dep['amount']:.2f}`\n"
                f"💵 **رصيدك الإجمالي الآن:** `${new_bal:.2f}`\n\n"
                f"يمكنك الآن استخدام الرصيد وشراء أي خدمة مباشرة من البوت."
            ),
            parse_mode="Markdown"
        )
    except Exception as e:
        logger.error(f"Error notifying user {dep['user_id']} of deposit approval: {e}")

async def reject_deposit_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    user = update.effective_user
    if user.id != ADMIN_ID:
        await query.answer("غير مصرح لك.", show_alert=True)
        return

    deposit_id = int(query.data.replace("adm_rejc_dep_", ""))
    dep = db.reject_deposit(deposit_id)

    if not dep:
        await query.answer("هذا الطلب تمت معالجته مسبقاً أو غير موجود.", show_alert=True)
        return

    await query.answer("❌ تم رفض الطلب.", show_alert=True)
    await query.edit_message_caption(
        caption=f"{query.message.caption}\n\n━━━━━━━━━━━━━━━━━━\n❌ **تم رفض هذا الطلب بواسطة المشرف.**",
        parse_mode="Markdown"
    )

    try:
        await context.bot.send_message(
            chat_id=dep["user_id"],
            text=(
                f"⚠️ **نأسف، تم رفض طلب شحن الرصيد رقم `#{deposit_id}`.**\n\n"
                "قد يكون سبب الرفض عدم وضوح بيانات التحويل أو عدم وصول المبلغ. يرجى مراجعة الدعم الفني للاستفسار."
            ),
            parse_mode="Markdown"
        )
    except Exception as e:
        logger.error(f"Error notifying user {dep['user_id']} of deposit rejection: {e}")

# Broadcast Conversation
async def start_broadcast(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    await query.message.reply_text(
        "📢 **إرسال إذاعة عامة:**\n\n"
        "أرسل الرسالة (نص، صورة مع نص، أو توجيه) التي ترغب في إرسالها إلى جميع مستخدمي البوت الآن:\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    return WAITING_FOR_BROADCAST_TEXT

async def execute_broadcast(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    user_ids = db.get_all_user_ids()
    sent_count = 0
    fail_count = 0

    status_msg = await update.message.reply_text(f"⏳ جاري بدء الإذاعة لـ {len(user_ids)} مستخدم...")

    for uid in user_ids:
        try:
            await update.message.copy(chat_id=uid)
            sent_count += 1
        except Exception:
            fail_count += 1

    await status_msg.edit_text(
        f"✅ **اكتملت الإذاعة بنجاح!**\n\n"
        f"• تم الإرسال بنجاح إلى: `{sent_count}` مستخدم\n"
        f"• تعذر الإرسال إلى: `{fail_count}` مستخدم (حظروا البوت)",
        parse_mode="Markdown"
    )
    return ConversationHandler.END

# Manual Balance Editing Conversation
async def start_balance_edit(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    await query.message.reply_text(
        "💰 **تعديل رصيد مستخدم يدوياً:**\n\n"
        "يمكنك استخدام **ايدي البوت (Account ID مثل 1001)** أو **ايدي تيليجرام**.\n\n"
        "أرسل المعطيات بالشكل التالي:\n"
        "`<ID> <amount>`\n\n"
        "أمثلة:\n"
        "• لإضافة 5 دولار بالـ Account ID: `1001 5`\n"
        "• لإضافة 10 دولار بالـ Telegram ID: `1790537848 10`\n"
        "• لخصم 2 دولار: `1001 -2`\n\n"
        "⚠️ للإلغاء أرسل /cancel",
        parse_mode="Markdown"
    )
    return WAITING_FOR_BALANCE_INPUT

async def execute_balance_edit(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    text = update.message.text.strip().split()
    if len(text) != 2:
        await update.message.reply_text("صيغة غير صحيحة. يرجى إرسال: `<ID> <المبلغ>`")
        return WAITING_FOR_BALANCE_INPUT

    try:
        target_id = int(text[0])
        amount = float(text[1])
    except ValueError:
        await update.message.reply_text("يرجى التأكد من كتابة أرقام صحيحة.")
        return WAITING_FOR_BALANCE_INPUT

    updated_user = db.update_balance(target_id, amount)
    if updated_user:
        acc_id = updated_user.get("account_id") or updated_user["telegram_id"]
        tg_id = updated_user["telegram_id"]
        current_bal = updated_user["balance"]
        user_name = updated_user.get("first_name", "المستخدم")

        await update.message.reply_text(
            f"✅ **تم تحديث الرصيد بنجاح!**\n\n"
            f"👤 **المستخدم:** {user_name}\n"
            f"🆔 **معرّف البوت (Account ID):** `{acc_id}`\n"
            f"🆔 **معرّف تيليجرام:** `{tg_id}`\n"
            f"💰 **المبلغ المعدل:** `${amount:+.2f}`\n"
            f"💵 **الرصيد الجديد:** `${current_bal:.2f}`",
            parse_mode="Markdown"
        )
        try:
            await context.bot.send_message(
                chat_id=tg_id,
                text=f"🔔 **تحديث رصيد محفظتك:**\nقام المشرف بتعديل رصيدك بمقدار `${amount:+.2f}`.\n💵 **رصيدك الحالي:** `${current_bal:.2f}`",
                parse_mode="Markdown"
            )
        except Exception:
            pass
    else:
        await update.message.reply_text("❌ تعذر التعديل: لم يتم العثور على مستخدم بهذا المعرف أو أن الرصيد سيصبح سالباً.")

    return ConversationHandler.END

# ----------------- Dynamic Category Management -----------------
async def manage_categories_menu(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    user = update.effective_user
    if user.id != ADMIN_ID:
        return

    await query.answer()
    categories = db.get_categories()

    text = (
        "📁 **لوحة إدارة الأقسام:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "الأقسام المتاحة حالياً في البوت:\n\n"
    )
    if not categories:
        text += "⚠️ لا يوجد أي قسم متاح حالياً.\n"
    else:
        for idx, cat in enumerate(categories, 1):
            text += f"{idx}. {cat['icon']} **{cat['name']}** (ID: `{cat['id']}`)\n"

    text += "\n💡 لحذف أو إخفاء قسم من القائمة، اضغط على زر الحذف الخاص به أدناه:"

    keyboard = []
    for cat in categories:
        keyboard.append([
            InlineKeyboardButton(f"❌ حذف قسم: {cat['icon']} {cat['name']}", callback_data=f"adm_del_cat_{cat['id']}")
        ])
    keyboard.append([InlineKeyboardButton("➕ إضافة قسم جديد", callback_data="adm_start_add_cat")])
    keyboard.append([InlineKeyboardButton("🔙 العودة للوحة الإدارة", callback_data="admin_dashboard")])

    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def delete_category_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    user = update.effective_user
    if user.id != ADMIN_ID:
        return

    cat_id = int(query.data.replace("adm_del_cat_", ""))
    success = db.delete_category(cat_id)
    if success:
        await query.answer("✅ تم إزالة القسم من القائمة بنجاح!", show_alert=True)
    else:
        await query.answer("فشل في حذف القسم.", show_alert=True)

    await manage_categories_menu(update, context)

async def start_add_category(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    text = (
        "➕ **إضافة قسم جديد إلى قائمة البوت:**\n\n"
        "أرسل اسم القسم متبوعاً بالأيقونة التعبيرية، أو الاسم فقط.\n"
        "أمثلة:\n"
        "• `💎 اشتراكات نتفلكس وبريميوم`\n"
        "• `🎁 كروت وبطاقات شحن`\n"
        "• `خدمات تويتر وإكس 🐦`\n\n"
        "⚠️ للإلغاء في أي وقت أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_CATEGORY_NAME

async def execute_add_category(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    raw_input = update.message.text.strip()
    if not raw_input:
        await update.message.reply_text("يرجى إرسال اسم صالح للقسم.")
        return WAITING_FOR_CATEGORY_NAME

    parts = raw_input.split()
    icon = "📁"
    name = raw_input

    if len(parts) > 1:
        if len(parts[0]) <= 2:
            icon = parts[0]
            name = " ".join(parts[1:])
        elif len(parts[-1]) <= 2:
            icon = parts[-1]
            name = " ".join(parts[:-1])

    cat_id = db.add_category(name=name, icon=icon)
    await update.message.reply_text(
        f"✅ **تمت إضافة القسم بنجاح!**\n\n"
        f"🆔 معرف القسم: `#{cat_id}`\n"
        f"🏷️ الاسم: {icon} **{name}**\n\n"
        "القسم الآن متاح فورا لجميع المستخدمين في قائمة الخدمات.",
        parse_mode="Markdown"
    )
    return ConversationHandler.END

# ----------------- Dynamic Texts & Messages Manager -----------------
async def manage_texts_menu(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    await query.answer()

    text = (
        "📝 **لوحة إدارة وتخصيص نصوص ورسائل البوت:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "يمكنك تعديل أي رسالة تظهر للمستخدمين وكتابة صيغتك الخاصة:\n"
    )
    keyboard = [
        [InlineKeyboardButton("👋 الرسالة الترحيبية (/start)", callback_data="adm_start_edit_welcome")],
        [InlineKeyboardButton("📢 رسالة الاشتراك الإجباري", callback_data="adm_start_edit_sub_text")],
        [InlineKeyboardButton("🔗 إدارة قنوات ومجموعات الاشتراك", callback_data="adm_manage_channels")],
        [InlineKeyboardButton("💳 رسالة شحن الرصيد", callback_data="adm_start_edit_dep_text")],
        [InlineKeyboardButton("💬 رسالة الدعم الفني", callback_data="adm_start_edit_sup_text")],
        [InlineKeyboardButton("👥 رسالة الإحالة ومكافأة الأصدقاء", callback_data="adm_start_edit_ref_text")],
        [InlineKeyboardButton("🎁 تعديل قيمة مكافأة الإحالة ($)", callback_data="adm_start_edit_reward")],
        [InlineKeyboardButton("🔙 العودة للوحة الإدارة", callback_data="admin_dashboard")]
    ]
    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def start_edit_welcome(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    current_welcome = db.get_setting("welcome_text", "الرسالة الافتراضية")

    text = (
        "📝 **تعديل الرسالة الترحيبية للبوت:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "📌 **الرسالة الحالية:**\n"
        f"{current_welcome}\n\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "أرسل الآن نص الرسالة الترحيبية الجديدة التي تريد ظهورها عند ضغط المستخدم /start.\n\n"
        "💡 **المتغيرات التلقائية المتاحة:**\n"
        "• `{name}`: اسم المستخدم\n"
        "• `{id}`: معرّف حساب المستخدم الخاص بالبوت\n"
        "• `{balance}`: رصيد محفظة المستخدم بالدولار\n"
        "• `{tg_id}`: معرّف تيليجرام\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_WELCOME_TEXT

async def execute_edit_welcome(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    new_text = update.message.text.strip()
    if not new_text:
        await update.message.reply_text("يرجى إرسال نص صالح.")
        return WAITING_FOR_WELCOME_TEXT

    db.set_setting("welcome_text", new_text)
    await update.message.reply_text(
        "✅ **تم حفظ وتحديث الرسالة الترحيبية بنجاح!**\n\n"
        "ستظهر رسالتك الجديدة فوراً لجميع المستخدمين عند فتح البوت أو الضغط على /start أو زر القائمة الرئيسية.",
        parse_mode="Markdown"
    )
    return ConversationHandler.END

# Channel Sub Text
async def start_edit_sub_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    from middlewares.channel_check import get_subscription_text
    current = get_subscription_text()

    text = (
        "📢 **تعديل رسالة الاشتراك الإجباري للقناة:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"النص الحالي:\n{current}\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "أرسل الآن النص الجديد الذي تريده أن يظهر للمستخدم غير المشترك:\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_SUB_TEXT

async def execute_edit_sub_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    new_text = update.message.text.strip()
    db.set_setting("channel_sub_text", new_text)
    await update.message.reply_text("✅ تم تحديث وحفظ رسالة الاشتراك الإجباري بنجاح!")
    return ConversationHandler.END

# Deposit Text
async def start_edit_dep_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    current = db.get_setting("deposit_text", "اختر طريقة الدفع المناسبة لك...")
    text = (
        "💳 **تعديل رسالة تعليمات شحن الرصيد:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"النص الحالي:\n{current}\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "أرسل الآن النص الجديد لصفحة شحن الرصيد:\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_DEPOSIT_TEXT

async def execute_edit_dep_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    new_text = update.message.text.strip()
    db.set_setting("deposit_text", new_text)
    await update.message.reply_text("✅ تم تحديث وحفظ رسالة شحن الرصيد بنجاح!")
    return ConversationHandler.END

# Support Text
async def start_edit_sup_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    current = db.get_setting("support_text", "فريق الدعم متواجد لخدمتك...")
    text = (
        "💬 **تعديل رسالة الدعم الفني:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"النص الحالي:\n{current}\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "أرسل الآن نص الدعم الفني الجديد (يمكنك استخدام `{admin_id}`):\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_SUPPORT_TEXT

async def execute_edit_sup_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    new_text = update.message.text.strip()
    db.set_setting("support_text", new_text)
    await update.message.reply_text("✅ تم تحديث وحفظ رسالة الدعم الفني بنجاح!")
    return ConversationHandler.END

# Referral Text
async def start_edit_ref_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    current = db.get_setting("referral_text", "احصل على مكافأة...")
    text = (
        "👥 **تعديل رسالة الإحالة ودعوة الأصدقاء:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"النص الحالي:\n{current}\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "أرسل الآن نص صفحة الإحالة الجديد.\n"
        "المتغيرات المتاحة:\n"
        "• `{link}`: رابط الإحالة الخاص بالمستخدم\n"
        "• `{reward}`: قيمة المكافأة\n"
        "• `{count}`: عدد إحالات المستخدم\n"
        "• `{earnings}`: أرباح المستخدم\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_REFERRAL_TEXT

async def execute_edit_ref_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    new_text = update.message.text.strip()
    db.set_setting("referral_text", new_text)
    await update.message.reply_text("✅ تم تحديث وحفظ رسالة الإحالة بنجاح!")
    return ConversationHandler.END

# Referral Reward Value
async def start_edit_reward(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    current = db.get_setting("referral_reward", "0.05")
    text = (
        "🎁 **تعديل قيمة مكافأة الإحالة ($):**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"القيمة الحالية: `${current}` لكل صديق مدعو ومثبت اشتراكه.\n\n"
        "أرسل القيمة الجديدة بالدولار (مثال: `0.10` أو `0.05` أو `0.25`):\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_REWARD_VALUE

async def execute_edit_reward(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    raw = update.message.text.strip().replace("$", "")
    try:
        val = float(raw)
        if val < 0:
            raise ValueError()
    except ValueError:
        await update.message.reply_text("يرجى إرسال رقم صالح للمكافأة.")
        return WAITING_FOR_REWARD_VALUE

    db.set_setting("referral_reward", str(val))
    await update.message.reply_text(f"✅ تم تحديث قيمة مكافأة الإحالة إلى `${val:.2f}` بنجاح!")
    return ConversationHandler.END

# ----------------- Dynamic Services & Pricing Management -----------------
async def manage_services_menu(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    await query.answer()

    services = db.get_all_services_admin()
    text = (
        "🏷️ **إدارة الخدمات والأسعار:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"إجمالي الخدمات النشطة: `{len(services)}` خدمة\n\n"
        "اختر خدمة من القائمة لتعديل سعرها أو حذفها، أو اضغط زر «إضافة خدمة جديدة»:"
    )

    keyboard = []
    for s in services[:15]:
        keyboard.append([
            InlineKeyboardButton(f"{s['category_icon']} {s['name']} (${s['price']:.2f})", callback_data=f"adm_svc_opts_{s['id']}")
        ])
    keyboard.append([InlineKeyboardButton("➕ إضافة خدمة جديدة", callback_data="adm_start_add_svc")])
    keyboard.append([InlineKeyboardButton("🔙 العودة للوحة الإدارة", callback_data="admin_dashboard")])

    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def service_options_menu(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    await query.answer()

    svc_id = int(query.data.replace("adm_svc_opts_", ""))
    service = db.get_service_by_id(svc_id)
    if not service:
        await query.answer("الخدمة غير موجودة.", show_alert=True)
        return

    text = (
        f"🏷️ **خيارات الخدمة:**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"📌 **الاسم:** {service['name']}\n"
        f"💰 **السعر الحالي:** `${service['price']:.2f}`\n"
        f"📝 **الوصف:** {service['description'] or 'لا يوجد'}\n"
        f"📊 **الحد:** {service['min_amount']} — {service['max_amount']}\n"
        f"⚙️ **النوع:** `{service['api_type']}`\n\n"
        "اختر ما تريد تعديله:"
    )

    keyboard = [
        [InlineKeyboardButton("💵 تعديل السعر", callback_data=f"adm_start_edit_price_{svc_id}")],
        [InlineKeyboardButton("❌ حذف الخدمة", callback_data=f"adm_del_svc_{svc_id}")],
        [InlineKeyboardButton("🔙 العودة لقائمة الخدمات", callback_data="adm_manage_services")]
    ]
    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def delete_service_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    svc_id = int(query.data.replace("adm_del_svc_", ""))
    db.delete_service(svc_id)
    await query.answer("✅ تم حذف الخدمة بنجاح!", show_alert=True)
    await manage_services_menu(update, context)

async def start_edit_price(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    svc_id = int(query.data.replace("adm_start_edit_price_", ""))
    context.user_data["edit_price_svc_id"] = svc_id
    service = db.get_service_by_id(svc_id)

    await query.message.reply_text(
        f"💵 **تعديل سعر خدمة: {service['name']}**\n\n"
        f"السعر الحالي: `${service['price']:.2f}`\n\n"
        "أرسل الآن السعر الجديد بالدولار (مثال: `1.50` أو `0.90`):\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    return WAITING_FOR_SERVICE_PRICE

async def execute_edit_price(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    text = update.message.text.strip().replace("$", "")
    try:
        new_price = float(text)
        if new_price < 0:
            raise ValueError()
    except ValueError:
        await update.message.reply_text("يرجى إرسال رقم سعر صالح.")
        return WAITING_FOR_SERVICE_PRICE

    svc_id = context.user_data.get("edit_price_svc_id")
    if svc_id:
        db.update_service_price(svc_id, new_price)
        await update.message.reply_text(f"✅ تم تحديث سعر الخدمة إلى `${new_price:.2f}` بنجاح!")
    context.user_data.clear()
    return ConversationHandler.END

async def start_add_service(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    categories = db.get_categories()
    cat_text = "\n".join([f"• ID: `{c['id']}` - {c['icon']} {c['name']}" for c in categories])

    text = (
        "➕ **إضافة خدمة جديدة:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "الأقسام المتاحة:\n"
        f"{cat_text}\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "أرسل بيانات الخدمة في رسالة واحدة مفصولة بخط عمودي `|` كالتالي:\n"
        "`<معرف القسم> | <اسم الخدمة> | <السعر> | <الوصف>`\n\n"
        "مثال:\n"
        "`1 | رقم واتساب كندي كود فوري | 0.85 | رقم لتفعيل واتساب لمرة واحدة`\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_SERVICE_DATA

async def execute_add_service(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    parts = [p.strip() for p in update.message.text.split("|")]
    if len(parts) < 3:
        await update.message.reply_text("صيغة غير صحيحة. يرجى إرسال: `<معرف القسم> | <اسم الخدمة> | <السعر> | <الوصف>`")
        return WAITING_FOR_SERVICE_DATA

    try:
        cat_id = int(parts[0])
        name = parts[1]
        price = float(parts[2].replace("$", ""))
        desc = parts[3] if len(parts) > 3 else "تنفيذ فوري"
    except Exception:
        await update.message.reply_text("يرجى التأكد من كتابة معرف القسم والسعر كأرقام صحيحة.")
        return WAITING_FOR_SERVICE_DATA

    svc_id = db.add_service(category_id=cat_id, name=name, description=desc, price=price)
    await update.message.reply_text(
        f"✅ **تمت إضافة الخدمة بنجاح!**\n\n"
        f"🔢 معرف الخدمة: `#{svc_id}`\n"
        f"🏷️ الاسم: {name}\n"
        f"💰 السعر: `${price:.2f}`\n\n"
        "أصبحت الخدمة متاحة الآن لجميع المستخدمين.",
        parse_mode="Markdown"
    )
    return ConversationHandler.END

# ----------------- Dynamic Payment Methods Management -----------------
async def manage_payments_menu(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    await query.answer()

    methods = db.get_payment_methods()
    text = (
        "💳 **إدارة بيانات وحسابات طرق الدفع:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "اضغط على طريقة الدفع التي تريد تعديل رقم حسابها أو تفاصيلها:"
    )

    keyboard = []
    for key, data in methods.items():
        keyboard.append([
            InlineKeyboardButton(f"✏️ تعديل: {data['title']}", callback_data=f"adm_edit_pm_{key}")
        ])
    keyboard.append([InlineKeyboardButton("🔙 العودة للوحة الإدارة", callback_data="admin_dashboard")])

    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def start_edit_payment(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    pm_key = query.data.replace("adm_edit_pm_", "")
    context.user_data["edit_pm_key"] = pm_key
    methods = db.get_payment_methods()
    method = methods.get(pm_key, {})

    text = (
        f"✏️ **تعديل بيانات: {method.get('title', pm_key)}**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"البيانات الحالية:\n{method.get('details', '')}\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "أرسل الآن البيانات ورقم الحساب والتعليمات الجديدة بالكامل:\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_PAYMENT_DETAILS

async def execute_edit_payment(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    new_details = update.message.text.strip()
    pm_key = context.user_data.get("edit_pm_key")
    if not pm_key:
        return ConversationHandler.END

    methods = db.get_payment_methods()
    if pm_key in methods:
        methods[pm_key]["details"] = new_details
        db.save_payment_methods(methods)
        await update.message.reply_text(
            f"✅ **تم تحديث بيانات التحويل لـ ({methods[pm_key]['title']}) بنجاح!**",
            parse_mode="Markdown"
        )
    context.user_data.clear()
    return ConversationHandler.END

# ----------------- User Lookup & Management -----------------
async def start_lookup_user(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    await query.message.reply_text(
        "🔍 **استعلام عن حساب مستخدم:**\n\n"
        "أرسل **آيدي البوت (Account ID مثل 1001)** أو **آيدي تيليجرام** للبحث وعرض كامل تفاصيل الحساب:\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    return WAITING_FOR_USER_LOOKUP

async def execute_lookup_user(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    raw = update.message.text.strip()
    if not raw.isdigit():
        await update.message.reply_text("يرجى إرسال رقم آيدي صالح.")
        return WAITING_FOR_USER_LOOKUP

    identifier = int(raw)
    user_data = db.find_user_by_id_or_account(identifier)
    if not user_data:
        await update.message.reply_text("❌ لم يتم العثور على أي مستخدم بهذا المعرف.")
        return ConversationHandler.END

    tg_id = user_data["telegram_id"]
    acc_id = user_data.get("account_id") or tg_id
    ref_stats = db.get_referral_stats(tg_id)
    orders = db.get_user_orders(tg_id, limit=5)
    ban_status = "⛔ محظور" if user_data["is_banned"] else "✅ نشط"

    text = (
        f"👤 **بيانات المستخدم التفصيلية:**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"🆔 **معرّف البوت (Account ID):** `{acc_id}`\n"
        f"🆔 **معرّف تيليجرام:** `{tg_id}`\n"
        f"👤 **الاسم:** {user_data['first_name']}\n"
        f"🔗 **اليوزر:** @{user_data['username'] or 'بدون معرف'}\n"
        f"💵 **الرصيد الحالي:** `${user_data['balance']:.2f}`\n"
        f"👥 **عدد الإحالات:** `{ref_stats['count']}`\n"
        f"📦 **عدد الطلبات:** `{len(orders)}`\n"
        f"🛡️ **حالة الحساب:** {ban_status}\n"
        f"📅 **تاريخ الانضمام:** `{user_data['created_at']}`"
    )

    ban_btn_text = "🟢 إلغاء الحظر" if user_data["is_banned"] else "🔴 حظر المستخدم"
    keyboard = [
        [InlineKeyboardButton(ban_btn_text, callback_data=f"adm_toggle_ban_{tg_id}")],
        [InlineKeyboardButton("💰 تعديل رصيده", callback_data="adm_start_edit_bal")],
        [InlineKeyboardButton("🔙 العودة للوحة الإدارة", callback_data="admin_dashboard")]
    ]
    await update.message.reply_text(text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")
    return ConversationHandler.END

async def toggle_ban_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    tg_id = int(query.data.replace("adm_toggle_ban_", ""))
    new_status = db.toggle_user_ban(tg_id)
    if new_status == 1:
        await query.answer("⛔ تم حظر المستخدم بنجاح!", show_alert=True)
    else:
        await query.answer("✅ تم إلغاء حظر المستخدم!", show_alert=True)
    await admin_dashboard_handler(update, context)

# ----------------- Hero-SMS API Integration Controls -----------------
async def herosms_menu_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    await query.answer()

    from services.sms_service import sms_client
    current_key = sms_client.get_api_key()
    key_preview = f"`{current_key[:6]}...{current_key[-4:]}`" if len(current_key) > 10 else "`غير مدخل بعد`"

    text = (
        "🔌 **إعدادات مزود الأرقام الافتراضية (Hero-SMS):**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "🌐 **الموقع:** `hero-sms.com`\n"
        "🔗 **البروتوكول:** `handler_api.php`\n"
        f"🔑 **مفتاح API Key الحالي:** {key_preview}\n\n"
        "💡 عند ربط الـ API Key، سيتمكن عملاء البوت من استخراج أرقام واتساب وتليجرام واستقبال أكواد التفعيل فوراً وتلقائياً!"
    )

    keyboard = [
        [InlineKeyboardButton("🔑 إدخال / تحديث API Key", callback_data="adm_start_set_herosms_key")],
        [InlineKeyboardButton("💰 فحص رصيد حساب Hero-SMS", callback_data="adm_check_herosms_bal")],
        [InlineKeyboardButton("🔙 العودة للوحة الإدارة", callback_data="admin_dashboard")]
    ]
    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def check_herosms_balance_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    await query.answer("جاري فحص الرصيد من hero-sms.com...", show_alert=False)

    from services.sms_service import sms_client
    bal = await sms_client.get_balance()
    if bal is not None:
        await query.answer(f"✅ رصيد حسابك في Hero-SMS هو: {bal:.2f}", show_alert=True)
    else:
        await query.answer("⚠️ تعذر التحقق من الرصيد! تأكد من إدخال API Key صالح ومفعل.", show_alert=True)

async def start_set_herosms_key(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    text = (
        "🔑 **ربط مفتاح API لموقع Hero-SMS:**\n\n"
        "انسخ مفتاح الـ API الخاص بحسابك من إعدادات حسابك في موقع `hero-sms.com` وأرسله هنا:\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_HEROSMS_KEY

async def execute_set_herosms_key(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    api_key = update.message.text.strip()
    if len(api_key) < 8:
        await update.message.reply_text("يرجى إرسال مفتاح API صالح.")
        return WAITING_FOR_HEROSMS_KEY

    from services.sms_service import sms_client
    sms_client.set_api_key(api_key)

    status_msg = await update.message.reply_text("⏳ جاري التحقق من صحة المفتاح والاتصال بموقع hero-sms.com...")
    bal = await sms_client.get_balance()

    if bal is not None:
        await status_msg.edit_text(
            f"✅ **تم ربط موقع Hero-SMS بنجاح!**\n\n"
            f"💰 **رصيد حسابك في الموقع:** `${bal:.2f}`\n\n"
            "الآن أي طلب شراء رقم واتساب أو تليجرام في البوت سيتم تنفيذه آلياً وسحب الرقم وإرسال كود التفعيل للعميل مباشرة!",
            parse_mode="Markdown"
        )
    else:
        await status_msg.edit_text(
            "⚠️ **تم حفظ المفتاح!**\n\n"
            "لم نتمكن من جلب الرصيد حالياً (قد يكون الرصيد 0 أو المفتاح غير مفعل بعد). يمكنك اختباره لاحقاً من زر «فحص رصيد حساب Hero-SMS».",
            parse_mode="Markdown"
        )

    return ConversationHandler.END

# ----------------- JustAnotherPanel SMM API Integration Controls -----------------
async def jap_menu_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    await query.answer()

    from services.smm_service import smm_client
    current_key = smm_client.get_api_key()
    key_preview = f"`{current_key[:6]}...{current_key[-4:]}`" if len(current_key) > 10 else "`غير مدخل بعد`"

    text = (
        "🚀 **إعدادات مزود السوشيال ميديا (JustAnotherPanel):**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "🌐 **الموقع:** `justanotherpanel.com`\n"
        "🔗 **البروتوكول:** `SMM API v2`\n"
        f"🔑 **مفتاح API Key الحالي:** {key_preview}\n\n"
        "💡 عند ربط الـ API Key، سيتم إرسال وتنفيذ طلبات السوشيال ميديا (متابعين، لايكات، مشاهدات تيك توك وإنستغرام وتليجرام) فورياً وتلقائياً عبر سيرفر JustAnotherPanel!"
    )

    keyboard = [
        [InlineKeyboardButton("🔑 إدخال / تحديث API Key", callback_data="adm_start_set_jap_key")],
        [InlineKeyboardButton("💰 فحص رصيد حساب JAP", callback_data="adm_check_jap_bal")],
        [InlineKeyboardButton("🔙 العودة للوحة الإدارة", callback_data="admin_dashboard")]
    ]
    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def check_jap_balance_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    await query.answer("جاري فحص الرصيد من justanotherpanel.com...", show_alert=False)

    from services.smm_service import smm_client
    bal = await smm_client.get_balance()
    if bal is not None:
        await query.answer(f"✅ رصيد حسابك في JustAnotherPanel هو: ${bal:.2f}", show_alert=True)
    else:
        await query.answer("⚠️ تعذر التحقق من الرصيد! تأكد من إدخال API Key صالح ومفعل.", show_alert=True)

async def start_set_jap_key(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    text = (
        "🔑 **ربط مفتاح API لموقع JustAnotherPanel:**\n\n"
        "انسخ مفتاح الـ API الخاص بحسابك من صفحة `Account / API` في موقع `justanotherpanel.com` وأرسله هنا:\n\n"
        "⚠️ للإلغاء أرسل /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_JAP_KEY

async def execute_set_jap_key(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    api_key = update.message.text.strip()
    if len(api_key) < 8:
        await update.message.reply_text("يرجى إرسال مفتاح API صالح.")
        return WAITING_FOR_JAP_KEY

    from services.smm_service import smm_client
    smm_client.set_api_key(api_key)

    status_msg = await update.message.reply_text("⏳ جاري التحقق من صحة المفتاح والاتصال بسيرفر JustAnotherPanel...")
    bal = await smm_client.get_balance()

    if bal is not None:
        await status_msg.edit_text(
            f"✅ **تم ربط سيرفر JustAnotherPanel بنجاح!**\n\n"
            f"💰 **رصيد حسابك في JAP:** `${bal:.2f}`\n\n"
            "الآن أي طلب لخدمات السوشيال ميديا سيتم تمريره تلقائياً إلى سيرفر JAP للبدء في تنفيذه فوراً!",
            parse_mode="Markdown"
        )
    else:
        await status_msg.edit_text(
            "⚠️ **تم حفظ المفتاح!**\n\n"
            "لم نتمكن من جلب الرصيد حالياً (تأكد من شحن حسابك في JAP وتفعيل مفتاح الـ API). يمكنك اختباره لاحقاً من زر «فحص رصيد حساب JAP».",
            parse_mode="Markdown"
        )

    return ConversationHandler.END

# ----------------- Dynamic Required Channels & Groups Management -----------------
async def manage_channels_menu(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return
    await query.answer()

    channels = db.get_required_channels()
    text = (
        "📢 **إدارة قنوات ومجموعات الاشتراك الإجباري:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "قائمة القنوات والمجموعات التي يُلزم البوت المستخدمين بالانضمام إليها لاستخدام الخدمات:\n\n"
    )

    if not channels:
        text += "⚠️ لا توجد أي قنوات اشتراك إجباري حالياً! (الاشتراك مفتوح للجميع)\n\n"
    else:
        for idx, chan in enumerate(channels, 1):
            text += f"{idx}. **{chan['title']}**\n   🆔 المعرّف: `{chan['channel_id']}`\n   🔗 الرابط: {chan['invite_link']}\n\n"

    text += (
        "⚠️ **ملاحظة هامة:** تأكد من إضافة البوت كمشرف (Admin) بصلاحيات المشرف داخل القنوات والمجموعات ليتمكن من التحقق بنجاح."
    )

    keyboard = []
    for chan in channels:
        keyboard.append([
            InlineKeyboardButton(f"❌ حذف: {chan['title'][:25]}", callback_data=f"adm_del_chan_{chan['id']}")
        ])

    keyboard.append([InlineKeyboardButton("➕ إضافة قناة أو مجموعة جديدة", callback_data="adm_start_add_chan")])
    keyboard.append([InlineKeyboardButton("🔙 العودة للوحة الإدارة", callback_data="admin_dashboard")])

    await query.edit_message_text(text=text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def delete_channel_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    if query.from_user.id != ADMIN_ID:
        return

    chan_id = int(query.data.replace("adm_del_chan_", ""))
    success = db.delete_required_channel(chan_id)
    if success:
        await query.answer("✅ تم حذف القناة من قائمة الاشتراك الإجباري بنجاح.", show_alert=True)
    else:
        await query.answer("⚠️ تعذر حذف القناة أو غير موجودة.", show_alert=True)

    await manage_channels_menu(update, context)

async def start_add_channel(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    if query.from_user.id != ADMIN_ID:
        return ConversationHandler.END

    text = (
        "➕ **إضافة قناة أو مجموعة جديدة للاشتراك الإجباري:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "أرسل بيانات القناة أو المجموعة بالصيغة التالية (مفصولة بعلامة |):\n\n"
        "`ايدي_القناة | اسم_القناة | رابط_الدعوة`\n\n"
        "📌 **أمثلة على الصيغة المطلوبة:**\n"
        "`-1006030566028 | قناتنا الرسمية | https://t.me/numberservicbot`\n"
        "`@channel_user | قناة العروض والتخفيضات | https://t.me/channel_user`\n"
        "`-1009876543210 | قروب المناقشات | https://t.me/+AbCdEfGh`\n\n"
        "⚠️ **تنبيه:** يرجى التأكد من رفع البوت مشرفاً داخل القناة أو المجموعة قبل إضافتها ليتمكن من التحقق من اشتراك الأعضاء!\n\n"
        "للإلغاء أرسل: /cancel"
    )
    await query.message.reply_text(text, parse_mode="Markdown")
    return WAITING_FOR_CHANNEL_DATA

async def execute_add_channel(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    raw_text = update.message.text.strip()
    parts = [p.strip() for p in raw_text.split("|")]
    if len(parts) < 3:
        await update.message.reply_text(
            "⚠️ **صيغة غير صحيحة!**\n\n"
            "يرجى إرسال البيانات مفصولة بعلامة `|` كالتالي:\n"
            "`ايدي_القناة | اسم_القناة | رابط_الدعوة`\n\n"
            "أو أرسل /cancel للإلغاء.",
            parse_mode="Markdown"
        )
        return WAITING_FOR_CHANNEL_DATA

    channel_id, title, invite_link = parts[0], parts[1], parts[2]
    
    if not invite_link.startswith("http"):
        await update.message.reply_text("⚠️ يرجى التأكد من إدخال رابط دعوة صحيح يبدأ بـ https://")
        return WAITING_FOR_CHANNEL_DATA

    db.add_required_channel(channel_id, title, invite_link)

    keyboard = [
        [InlineKeyboardButton("📢 عرض قنوات الاشتراك الإجباري", callback_data="adm_manage_channels")],
        [InlineKeyboardButton("⚙️ لوحة الإدارة", callback_data="admin_dashboard")]
    ]

    await update.message.reply_text(
        f"✅ **تمت إضافة القناة/المجموعة بنجاح!**\n\n"
        f"📌 **الاسم:** {title}\n"
        f"🆔 **المعرّف:** `{channel_id}`\n"
        f"🔗 **الرابط:** {invite_link}\n\n"
        "الآن لن يتمكن أي مستخدم من الدخول للبوت دون الانضمام إليها.",
        reply_markup=InlineKeyboardMarkup(keyboard),
        parse_mode="Markdown"
    )
    return ConversationHandler.END

async def cancel_admin_action(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    context.user_data.clear()
    await update.message.reply_text("تم إلغاء الإجراء.")
    return ConversationHandler.END
