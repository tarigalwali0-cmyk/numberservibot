import logging
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import ContextTypes
from database.db import db
from config import ADMIN_ID, REFERRAL_REWARD
from middlewares.channel_check import is_subscribed, check_user_subscriptions, get_join_channel_keyboard, get_subscription_text

logger = logging.getLogger(__name__)

def get_main_menu_keyboard(user_id: int) -> InlineKeyboardMarkup:
    buttons = [
        [InlineKeyboardButton("🛍️ تصفح الأقسام والخدمات", callback_data="categories_menu")],
        [
            InlineKeyboardButton("💳 شحن الرصيد", callback_data="deposit_menu"),
            InlineKeyboardButton("👤 حسابي ومحفظتي", callback_data="my_profile")
        ],
        [
            InlineKeyboardButton("📦 طلباتي الأخيرة", callback_data="my_orders"),
            InlineKeyboardButton("👥 رابط الإحالة والأرباح", callback_data="my_referral")
        ],
        [InlineKeyboardButton("💬 الدعم الفني والاستفسارات", callback_data="contact_support")]
    ]
    if user_id == ADMIN_ID:
        buttons.append([InlineKeyboardButton("⚙️ لوحة تحكم الإدارة (Admin)", callback_data="admin_dashboard")])
    return InlineKeyboardMarkup(buttons)

async def start_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user = update.effective_user
    chat = update.effective_chat
    if not user or not chat:
        return

    # Check for referral payload in /start
    referrer_id = None
    if context.args and len(context.args) > 0:
        raw_arg = context.args[0]
        # Supports ref_12345 or PLUS-12345 (same style as plluspro/vwlbot)
        clean_arg = raw_arg.replace("ref_", "").replace("PLUS-", "")
        if clean_arg.isdigit():
            referrer_id = int(clean_arg)

    # Register or get user
    db_user = db.get_or_create_user(
        telegram_id=user.id,
        username=user.username,
        first_name=user.first_name,
        referrer_id=referrer_id
    )

    # Mandatory Channel Check
    subscribed, missing_channels = await check_user_subscriptions(context, user.id)
    if not subscribed:
        await context.bot.send_message(
            chat_id=chat.id,
            text=get_subscription_text(missing_channels),
            reply_markup=get_join_channel_keyboard(missing_channels),
            parse_mode="Markdown"
        )
        return

    account_id = db_user.get("account_id") or user.id
    default_welcome = (
        f"👋 **أهلاً بك يا {user.first_name} في بوت خدمات نمبر برو!** 🌟\n\n"
        f"🆔 **معرّف حسابك الخاص في البوت (ID):** `{account_id}`\n"
        f"💰 **رصيدك المتوفر:** `${db_user['balance']:.2f}`\n\n"
        "المنصة الأولى المتكاملة لشراء وتفعيل:\n"
        "• 📱 أرقام واتساب وتليجرام للتفعيل الفوري (SMS OTP)\n"
        "• ✈️ حسابات تليجرام قديمة وجاهزة (Session / Tdata)\n"
        "• 🚀 خدمات السوشيال ميديا (متابعين، لايكات، مشاهدات)\n"
        "• 🎮 شحن شدات الألعاب بأسعار منافسة وتنفيذ فوري\n\n"
        "اختر من القائمة أدناه للبدء:"
    )
    custom_welcome = db.get_setting("welcome_text", "")
    if custom_welcome:
        welcome_text = (
            custom_welcome
            .replace("{name}", user.first_name)
            .replace("{id}", str(account_id))
            .replace("{balance}", f"{db_user['balance']:.2f}")
            .replace("{tg_id}", str(user.id))
        )
    else:
        welcome_text = default_welcome

    if update.callback_query:
        await update.callback_query.answer()
        await update.callback_query.edit_message_text(
            text=welcome_text,
            reply_markup=get_main_menu_keyboard(user.id),
            parse_mode="Markdown"
        )
    else:
        await update.message.reply_text(
            text=welcome_text,
            reply_markup=get_main_menu_keyboard(user.id),
            parse_mode="Markdown"
        )

async def check_subscription_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    user = update.effective_user

    subscribed, missing_channels = await check_user_subscriptions(context, user.id, force_check=True)
    if subscribed:
        await query.answer("تم التحقق بنجاح! مرحباً بك.", show_alert=True)
        await start_handler(update, context)
    else:
        await query.answer("⚠️ لم يتم العثور على اشتراكك في جميع القنوات/المجموعات بعد!", show_alert=True)
        try:
            await query.edit_message_text(
                text=get_subscription_text(missing_channels),
                reply_markup=get_join_channel_keyboard(missing_channels),
                parse_mode="Markdown"
            )
        except Exception:
            pass

async def profile_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    user = update.effective_user

    db_user = db.get_user(user.id)
    if not db_user:
        await query.edit_message_text("حدث خطأ أثناء جلب بيانات الحساب.")
        return

    ref_stats = db.get_referral_stats(user.id)
    account_id = db_user.get("account_id") or user.id
    profile_text = (
        f"👤 **ملف الحساب والمحفظة:**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"🆔 **معرّف حسابك في البوت (ID):** `{account_id}`\n"
        f"🆔 **معرّف تيليجرام:** `{user.id}`\n"
        f"👤 **الاسم:** {user.first_name}\n"
        f"💵 **الرصيد المتاح:** `${db_user['balance']:.2f}`\n"
        f"👥 **عدد الإحالات الناجحة:** `{ref_stats['count']}` مستخدم\n"
        f"🎁 **أرباح الإحالات:** `${ref_stats['earnings']:.2f}`\n"
        f"📅 **تاريخ الانضمام:** `{db_user['created_at'][:10]}`\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"💡 يمكنك مشاركة معرف حسابك `{account_id}` مع الإدارة عند شحن الرصيد يدوياً."
    )

    keyboard = [
        [InlineKeyboardButton("💳 شحن رصيد الآن", callback_data="deposit_menu")],
        [InlineKeyboardButton("📦 سجل طلباتي", callback_data="my_orders")],
        [InlineKeyboardButton("🔙 العودة للقائمة الرئيسية", callback_data="main_menu")]
    ]
    await query.edit_message_text(text=profile_text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def referral_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    user = update.effective_user

    bot_info = await context.bot.get_me()
    ref_link = f"https://t.me/{bot_info.username}?start=ref_{user.id}"
    ref_stats = db.get_referral_stats(user.id)
    try:
        reward_val = float(db.get_setting("referral_reward", str(REFERRAL_REWARD)))
    except Exception:
        reward_val = REFERRAL_REWARD

    default_referral = (
        f"👥 **نظام الإحالة ومكافآت الأصدقاء:**\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"احصل على **${reward_val:.2f}** رصيد مجاني يُضاف لمحفظتك تلقائياً عن كل صديق يقوم بالدخول للبوت والاشتراك عبر رابطك الخاص!\n\n"
        f"🔗 **رابط الدعوة الخاص بك:**\n"
        f"`{ref_link}`\n\n"
        f"📊 **إحصائياتك:**\n"
        f"• عدد الأشخاص الذين قمت بدعوتهم: `{ref_stats['count']}`\n"
        f"• إجمالي أرباحك من الإحالات: `${ref_stats['earnings']:.2f}`\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"اضغط على الرابط أعلاه لنسخه ومشاركته في القنوات والمجموعات!"
    )
    custom_ref = db.get_setting("referral_text", "")
    if custom_ref:
        referral_text = (
            custom_ref
            .replace("{reward}", f"{reward_val:.2f}")
            .replace("{link}", ref_link)
            .replace("{count}", str(ref_stats['count']))
            .replace("{earnings}", f"{ref_stats['earnings']:.2f}")
        )
    else:
        referral_text = default_referral

    keyboard = [
        [InlineKeyboardButton("📲 مشاركة الرابط مع الأصدقاء", url=f"https://t.me/share/url?url={ref_link}&text=افضل%20بوت%20لشحن%20الالعاب%20والارقام%20الوهمية%20والسوشيال%20ميديا%20🎁")],
        [InlineKeyboardButton("🔙 العودة للقائمة الرئيسية", callback_data="main_menu")]
    ]
    await query.edit_message_text(text=referral_text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def orders_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    user = update.effective_user

    orders = db.get_user_orders(user.id, limit=5)
    if not orders:
        orders_text = "📦 **سجل طلباتك:**\n\nليس لديك أي طلبات سابقة حتى الآن. يمكنك تصفح الخدمات والطلب فوراً!"
    else:
        orders_text = "📦 **آخر طلباتك المسجلة:**\n━━━━━━━━━━━━━━━━━━\n"
        for o in orders:
            status_emoji = {
                "pending": "⏳ قيد الانتظار",
                "processing": "⚙️ قيد التنفيذ",
                "completed": "✅ مكتمل",
                "cancelled": "❌ ملغي ومسترد"
            }.get(o["status"], o["status"])
            orders_text += (
                f"🔹 **طلب #{o['id']}** | {o['service_name']}\n"
                f"• الكمية: `{o['quantity']}` | التكلفة: `${o['cost']:.2f}`\n"
                f"• الحالة: {status_emoji}\n"
                f"• الرابط/الهدف: `{o['target_link']}`\n\n"
            )

    keyboard = [
        [InlineKeyboardButton("🛍️ طلب خدمة جديدة", callback_data="categories_menu")],
        [InlineKeyboardButton("🔙 العودة للقائمة الرئيسية", callback_data="main_menu")]
    ]
    await query.edit_message_text(text=orders_text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")

async def support_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()

    default_support = (
        "💬 **الدعم الفني وخدمة العملاء:**\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "إذا واجهتك أي مشكلة في شحن الرصيد أو تنفيذ الطلبات، فريق الدعم متواجد لخدمتك على مدار الساعة:\n\n"
        f"👨‍💻 **المشرف المباشر:** [اضغط هنا لمراسلة الإدارة](tg://user?id={ADMIN_ID})\n"
        f"🆔 معرف الأدمن: `{ADMIN_ID}`"
    )
    custom_support = db.get_setting("support_text", "")
    if custom_support:
        support_text = custom_support.replace("{admin_id}", str(ADMIN_ID))
    else:
        support_text = default_support

    keyboard = [
        [InlineKeyboardButton("💬 مراسلة المشرف الآن", url=f"tg://user?id={ADMIN_ID}")],
        [InlineKeyboardButton("🔙 العودة للقائمة الرئيسية", callback_data="main_menu")]
    ]
    await query.edit_message_text(text=support_text, reply_markup=InlineKeyboardMarkup(keyboard), parse_mode="Markdown")
