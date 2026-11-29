import logging
import warnings
from telegram import Update
from telegram.error import BadRequest
from telegram.warnings import PTBUserWarning

# Suppress cosmetic PTB user warnings
warnings.filterwarnings("ignore", category=PTBUserWarning)
from telegram.ext import (
    Application,
    CommandHandler,
    CallbackQueryHandler,
    MessageHandler,
    ConversationHandler,
    filters,
    ContextTypes
)

from config import BOT_TOKEN, ADMIN_ID
from database.db import db
from handlers.user_handlers import (
    start_handler,
    check_subscription_callback,
    profile_handler,
    referral_handler,
    orders_handler,
    support_handler
)
from handlers.deposit_handlers import (
    deposit_menu_handler,
    deposit_method_selected,
    ask_receipt_step,
    receive_receipt_photo,
    cancel_deposit,
    WAITING_FOR_DEPOSIT_RECEIPT
)
from handlers.services_handlers import (
    categories_menu_handler,
    category_detail_handler,
    service_detail_handler,
    order_start_step,
    receive_order_link,
    receive_order_qty,
    cancel_order,
    check_sms_callback,
    cancel_sms_callback,
    WAITING_FOR_ORDER_LINK,
    WAITING_FOR_ORDER_QTY
)
from handlers.admin_handlers import (
    admin_dashboard_handler,
    approve_deposit_callback,
    reject_deposit_callback,
    start_broadcast,
    execute_broadcast,
    start_balance_edit,
    execute_balance_edit,
    manage_categories_menu,
    delete_category_callback,
    start_add_category,
    execute_add_category,
    manage_texts_menu,
    start_edit_welcome,
    execute_edit_welcome,
    start_edit_sub_text,
    execute_edit_sub_text,
    start_edit_dep_text,
    execute_edit_dep_text,
    start_edit_sup_text,
    execute_edit_sup_text,
    start_edit_ref_text,
    execute_edit_ref_text,
    start_edit_reward,
    execute_edit_reward,
    manage_services_menu,
    service_options_menu,
    delete_service_callback,
    start_add_service,
    execute_add_service,
    start_edit_price,
    execute_edit_price,
    manage_payments_menu,
    start_edit_payment,
    execute_edit_payment,
    start_lookup_user,
    execute_lookup_user,
    toggle_ban_callback,
    herosms_menu_handler,
    check_herosms_balance_callback,
    start_set_herosms_key,
    execute_set_herosms_key,
    jap_menu_handler,
    check_jap_balance_callback,
    start_set_jap_key,
    execute_set_jap_key,
    manage_channels_menu,
    delete_channel_callback,
    start_add_channel,
    execute_add_channel,
    cancel_admin_action,
    WAITING_FOR_BROADCAST_TEXT,
    WAITING_FOR_BALANCE_INPUT,
    WAITING_FOR_CATEGORY_NAME,
    WAITING_FOR_WELCOME_TEXT,
    WAITING_FOR_SUB_TEXT,
    WAITING_FOR_DEPOSIT_TEXT,
    WAITING_FOR_SUPPORT_TEXT,
    WAITING_FOR_REFERRAL_TEXT,
    WAITING_FOR_REWARD_VALUE,
    WAITING_FOR_SERVICE_DATA,
    WAITING_FOR_SERVICE_PRICE,
    WAITING_FOR_PAYMENT_DETAILS,
    WAITING_FOR_USER_LOOKUP,
    WAITING_FOR_HEROSMS_KEY,
    WAITING_FOR_JAP_KEY,
    WAITING_FOR_CHANNEL_DATA
)

# Logging configuration
logging.basicConfig(
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    level=logging.INFO
)
logger = logging.getLogger(__name__)

async def global_error_handler(update: object, context: ContextTypes.DEFAULT_TYPE):
    """Graceful error handler suppressing cosmetic warnings like 'Message is not modified'."""
    if isinstance(context.error, BadRequest):
        if "Message is not modified" in str(context.error):
            return
    logger.error(f"Unhandled update error: {context.error}")

def main():
    logger.info("Initializing numberservibot application with full Admin Suite & optimizations...")
    app = (
        Application.builder()
        .token(BOT_TOKEN)
        .connect_timeout(30.0)
        .read_timeout(30.0)
        .write_timeout(30.0)
        .build()
    )

    # 1. Deposit Conversation Handler
    deposit_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(ask_receipt_step, pattern=r"^start_submit_receipt_")
        ],
        states={
            WAITING_FOR_DEPOSIT_RECEIPT: [
                MessageHandler(filters.PHOTO | filters.Document.ALL, receive_receipt_photo)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_deposit)],
        per_message=False
    )

    # 2. Service Order Conversation Handler
    order_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(order_start_step, pattern=r"^order_start_")
        ],
        states={
            WAITING_FOR_ORDER_LINK: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, receive_order_link)
            ],
            WAITING_FOR_ORDER_QTY: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, receive_order_qty)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_order)],
        per_message=False
    )

    # 3. Admin Broadcast Conversation Handler
    broadcast_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_broadcast, pattern=r"^adm_start_broadcast$")
        ],
        states={
            WAITING_FOR_BROADCAST_TEXT: [
                MessageHandler(filters.ALL & ~filters.COMMAND, execute_broadcast)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 4. Admin Balance Edit Conversation Handler
    balance_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_balance_edit, pattern=r"^adm_start_edit_bal$")
        ],
        states={
            WAITING_FOR_BALANCE_INPUT: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_balance_edit)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 5. Admin Welcome Message Edit Conversation Handler
    welcome_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_edit_welcome, pattern=r"^adm_start_edit_welcome$")
        ],
        states={
            WAITING_FOR_WELCOME_TEXT: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_edit_welcome)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 6. Admin Add Category Conversation Handler
    add_cat_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_add_category, pattern=r"^adm_start_add_cat$")
        ],
        states={
            WAITING_FOR_CATEGORY_NAME: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_add_category)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 7. Admin Add Service Conversation Handler
    add_svc_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_add_service, pattern=r"^adm_start_add_svc$")
        ],
        states={
            WAITING_FOR_SERVICE_DATA: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_add_service)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 8. Admin Edit Service Price Conversation Handler
    edit_price_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_edit_price, pattern=r"^adm_start_edit_price_")
        ],
        states={
            WAITING_FOR_SERVICE_PRICE: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_edit_price)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 9. Admin Edit Payment Methods Conversation Handler
    edit_pm_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_edit_payment, pattern=r"^adm_edit_pm_")
        ],
        states={
            WAITING_FOR_PAYMENT_DETAILS: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_edit_payment)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 10. Admin User Lookup Conversation Handler
    user_lookup_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_lookup_user, pattern=r"^adm_start_lookup_user$")
        ],
        states={
            WAITING_FOR_USER_LOOKUP: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_lookup_user)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 11. Admin Hero-SMS API Key Conversation Handler
    herosms_key_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_set_herosms_key, pattern=r"^adm_start_set_herosms_key$")
        ],
        states={
            WAITING_FOR_HEROSMS_KEY: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_set_herosms_key)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 12. Admin JustAnotherPanel API Key Conversation Handler
    jap_key_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_set_jap_key, pattern=r"^adm_start_set_jap_key$")
        ],
        states={
            WAITING_FOR_JAP_KEY: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_set_jap_key)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 13. Channel Subscription Text Conversation Handler
    sub_text_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_edit_sub_text, pattern=r"^adm_start_edit_sub_text$")
        ],
        states={
            WAITING_FOR_SUB_TEXT: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_edit_sub_text)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 14. Deposit Text Conversation Handler
    dep_text_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_edit_dep_text, pattern=r"^adm_start_edit_dep_text$")
        ],
        states={
            WAITING_FOR_DEPOSIT_TEXT: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_edit_dep_text)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 15. Support Text Conversation Handler
    sup_text_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_edit_sup_text, pattern=r"^adm_start_edit_sup_text$")
        ],
        states={
            WAITING_FOR_SUPPORT_TEXT: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_edit_sup_text)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 16. Referral Text Conversation Handler
    ref_text_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_edit_ref_text, pattern=r"^adm_start_edit_ref_text$")
        ],
        states={
            WAITING_FOR_REFERRAL_TEXT: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_edit_ref_text)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 17. Referral Reward Value Conversation Handler
    reward_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_edit_reward, pattern=r"^adm_start_edit_reward$")
        ],
        states={
            WAITING_FOR_REWARD_VALUE: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_edit_reward)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # 18. Add Required Channel Conversation Handler
    add_channel_conv = ConversationHandler(
        entry_points=[
            CallbackQueryHandler(start_add_channel, pattern=r"^adm_start_add_chan$")
        ],
        states={
            WAITING_FOR_CHANNEL_DATA: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, execute_add_channel)
            ]
        },
        fallbacks=[CommandHandler("cancel", cancel_admin_action)],
        per_message=False
    )

    # Register Conversations first
    app.add_handler(deposit_conv)
    app.add_handler(order_conv)
    app.add_handler(broadcast_conv)
    app.add_handler(balance_conv)
    app.add_handler(welcome_conv)
    app.add_handler(sub_text_conv)
    app.add_handler(dep_text_conv)
    app.add_handler(sup_text_conv)
    app.add_handler(ref_text_conv)
    app.add_handler(reward_conv)
    app.add_handler(add_channel_conv)
    app.add_handler(add_cat_conv)
    app.add_handler(add_svc_conv)
    app.add_handler(edit_price_conv)
    app.add_handler(edit_pm_conv)
    app.add_handler(user_lookup_conv)
    app.add_handler(herosms_key_conv)
    app.add_handler(jap_key_conv)

    # Register Base Commands
    app.add_handler(CommandHandler("start", start_handler))
    app.add_handler(CommandHandler("admin", admin_dashboard_handler))

    # Register Callbacks - User Navigation
    app.add_handler(CallbackQueryHandler(check_subscription_callback, pattern=r"^check_subscription$"))
    app.add_handler(CallbackQueryHandler(start_handler, pattern=r"^main_menu$"))
    app.add_handler(CallbackQueryHandler(profile_handler, pattern=r"^my_profile$"))
    app.add_handler(CallbackQueryHandler(referral_handler, pattern=r"^my_referral$"))
    app.add_handler(CallbackQueryHandler(orders_handler, pattern=r"^my_orders$"))
    app.add_handler(CallbackQueryHandler(support_handler, pattern=r"^contact_support$"))

    # Deposit Handlers
    app.add_handler(CallbackQueryHandler(deposit_menu_handler, pattern=r"^deposit_menu$"))
    app.add_handler(CallbackQueryHandler(deposit_method_selected, pattern=r"^dep_method_"))

    # Catalog & Services Handlers
    app.add_handler(CallbackQueryHandler(categories_menu_handler, pattern=r"^categories_menu$"))
    app.add_handler(CallbackQueryHandler(category_detail_handler, pattern=r"^cat_"))
    app.add_handler(CallbackQueryHandler(service_detail_handler, pattern=r"^svc_"))

    # Admin Dashboard Handlers
    app.add_handler(CallbackQueryHandler(admin_dashboard_handler, pattern=r"^admin_dashboard$"))
    app.add_handler(CallbackQueryHandler(manage_channels_menu, pattern=r"^adm_manage_channels$"))
    app.add_handler(CallbackQueryHandler(delete_channel_callback, pattern=r"^adm_del_chan_"))
    app.add_handler(CallbackQueryHandler(manage_texts_menu, pattern=r"^adm_manage_texts$"))
    app.add_handler(CallbackQueryHandler(manage_categories_menu, pattern=r"^adm_manage_cats$"))
    app.add_handler(CallbackQueryHandler(delete_category_callback, pattern=r"^adm_del_cat_"))
    app.add_handler(CallbackQueryHandler(manage_services_menu, pattern=r"^adm_manage_services$"))
    app.add_handler(CallbackQueryHandler(service_options_menu, pattern=r"^adm_svc_opts_"))
    app.add_handler(CallbackQueryHandler(delete_service_callback, pattern=r"^adm_del_svc_"))
    app.add_handler(CallbackQueryHandler(manage_payments_menu, pattern=r"^adm_manage_payments$"))
    app.add_handler(CallbackQueryHandler(toggle_ban_callback, pattern=r"^adm_toggle_ban_"))
    app.add_handler(CallbackQueryHandler(herosms_menu_handler, pattern=r"^adm_herosms_menu$"))
    app.add_handler(CallbackQueryHandler(check_herosms_balance_callback, pattern=r"^adm_check_herosms_bal$"))
    app.add_handler(CallbackQueryHandler(jap_menu_handler, pattern=r"^adm_jap_menu$"))
    app.add_handler(CallbackQueryHandler(check_jap_balance_callback, pattern=r"^adm_check_jap_bal$"))
    app.add_handler(CallbackQueryHandler(check_sms_callback, pattern=r"^chk_sms_"))
    app.add_handler(CallbackQueryHandler(cancel_sms_callback, pattern=r"^cncl_sms_"))
    app.add_handler(CallbackQueryHandler(approve_deposit_callback, pattern=r"^adm_appr_dep_"))
    app.add_handler(CallbackQueryHandler(reject_deposit_callback, pattern=r"^adm_rejc_dep_"))

    # Error Handler
    app.add_error_handler(global_error_handler)

    logger.info("Bot starting in polling mode...")
    app.run_polling(drop_pending_updates=True, allowed_updates=Update.ALL_TYPES, bootstrap_retries=-1)

if __name__ == "__main__":
    import time
    while True:
        try:
            main()
        except KeyboardInterrupt:
            break
        except Exception as e:
            logger.error(f"Bot encountered error: {e}. Auto-recovering in 5 seconds...")
            time.sleep(5)
