import sqlite3
import threading
from typing import Optional, List, Dict, Any
from config import DB_PATH, REFERRAL_REWARD

class Database:
    _instance = None
    _lock = threading.Lock()

    def __new__(cls):
        with cls._lock:
            if cls._instance is None:
                cls._instance = super(Database, cls).__new__(cls)
                cls._instance._init_db()
        return cls._instance

    def _get_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(DB_PATH, timeout=20.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        return conn

    def _init_db(self):
        with self._get_connection() as conn:
            cursor = conn.cursor()
            
            # Users table
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS users (
                telegram_id INTEGER PRIMARY KEY,
                account_id INTEGER UNIQUE,
                username TEXT,
                first_name TEXT,
                balance REAL DEFAULT 0.0,
                referred_by INTEGER,
                is_banned INTEGER DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """)

            # Ensure account_id column exists if table was created previously
            try:
                cursor.execute("ALTER TABLE users ADD COLUMN account_id INTEGER")
                conn.commit()
            except sqlite3.OperationalError:
                pass

            # Backfill any existing users without account_id
            cursor.execute("SELECT telegram_id FROM users WHERE account_id IS NULL ORDER BY created_at ASC")
            for row in cursor.fetchall():
                cursor.execute("SELECT COALESCE(MAX(account_id), 1000) + 1 FROM users")
                next_acc = cursor.fetchone()[0]
                cursor.execute("UPDATE users SET account_id = ? WHERE telegram_id = ?", (next_acc, row["telegram_id"]))
            conn.commit()

            # Categories table
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                icon TEXT NOT NULL,
                is_active INTEGER DEFAULT 1
            )
            """)

            # Services table
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS services (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                description TEXT,
                price REAL NOT NULL,
                min_amount INTEGER DEFAULT 1,
                max_amount INTEGER DEFAULT 100000,
                api_type TEXT DEFAULT 'manual',
                api_service_id TEXT,
                is_active INTEGER DEFAULT 1,
                FOREIGN KEY (category_id) REFERENCES categories (id)
            )
            """)

            # Deposits table
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS deposits (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                method TEXT NOT NULL,
                amount REAL NOT NULL,
                receipt_file_id TEXT NOT NULL,
                status TEXT DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users (telegram_id)
            )
            """)

            # Orders table
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                service_id INTEGER NOT NULL,
                target_link TEXT NOT NULL,
                quantity INTEGER NOT NULL,
                cost REAL NOT NULL,
                status TEXT DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users (telegram_id),
                FOREIGN KEY (service_id) REFERENCES services (id)
            )
            """)

            # Settings table
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
            """)

            # Required Force-Subscribe Channels & Groups table
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS required_channels (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                channel_id TEXT NOT NULL,
                title TEXT NOT NULL,
                invite_link TEXT NOT NULL,
                is_active INTEGER DEFAULT 1
            )
            """)

            cursor.execute("SELECT COUNT(*) FROM required_channels")
            if cursor.fetchone()[0] == 0:
                from config import CHANNEL_ID, CHANNEL_USERNAME, CHANNEL_INVITE_LINK
                cursor.execute("""
                    INSERT INTO required_channels (channel_id, title, invite_link, is_active)
                    VALUES (?, ?, ?, 1)
                """, (str(CHANNEL_ID), f"قناة @{CHANNEL_USERNAME} الرسمية", CHANNEL_INVITE_LINK))

            conn.commit()
            self._seed_default_catalog(cursor, conn)

    def _seed_default_catalog(self, cursor: sqlite3.Cursor, conn: sqlite3.Connection):
        cursor.execute("SELECT COUNT(*) FROM categories")
        if cursor.fetchone()[0] == 0:
            categories = [
                ("أرقام واتساب وتفعيل SMS", "📱"),
                ("حسابات تليجرام جاهزة (Session/Tdata)", "✈️"),
                ("خدمات إنستغرام (متابعين ولايكات)", "📷"),
                ("خدمات تيك توك (مشاهدات ومتابعين)", "🎵"),
                ("خدمات تيليجرام (أعضاء ومشاهدات)", "📢"),
                ("شحن ألعاب (شدات ببجي وفري فاير)", "🎮")
            ]
            cursor.executemany("INSERT INTO categories (name, icon) VALUES (?, ?)", categories)
            conn.commit()

            # Seed services for each category
            cursor.execute("SELECT id, name FROM categories")
            cat_map = {row["name"]: row["id"] for row in cursor.fetchall()}

            services = [
                (cat_map["أرقام واتساب وتفعيل SMS"], "رقم واتساب أمريكي (+1) مع كود تفعيل فوري", "رقم مؤقت لاستلام كود واتساب لمرة واحدة", 0.50, 1, 1, "sms"),
                (cat_map["أرقام واتساب وتفعيل SMS"], "رقم تليجرام بريطاني (+44) كود فوري", "رقم مؤقت لاستلام كود تليجرام لمرة واحدة", 0.75, 1, 1, "sms"),
                (cat_map["أرقام واتساب وتفعيل SMS"], "رقم واتساب روسي (+7) جاهز", "رقم وهمي مخصص لواتساب", 0.60, 1, 1, "sms"),
                (cat_map["حسابات تليجرام جاهزة (Session/Tdata)"], "حساب تليجرام عمر شهر مع ملف Session", "حساب جاهز ونظيف مفعل برقم دولي", 1.20, 1, 10, "manual"),
                (cat_map["خدمات إنستغرام (متابعين ولايكات)"], "متابعين إنستغرام مكس [ضمان 30 يوم]", "سرعة 10K باليوم - حقيقي مكس", 0.80, 100, 50000, "smm"),
                (cat_map["خدمات إنستغرام (متابعين ولايكات)"], "لايكات إنستغرام فورية [سريعة جداً]", "تبدأ فوراً بدون كلمة سر", 0.20, 50, 20000, "smm"),
                (cat_map["خدمات تيك توك (مشاهدات ومتابعين)"], "مشاهدات تيك توك فائقة السرعة [مليون مشاهدة]", "السرعة: مليون خلال ساعة", 0.05, 1000, 1000000, "smm"),
                (cat_map["خدمات تيك توك (مشاهدات ومتابعين)"], "متابعين تيك توك حقيقيين", "متابعين بجودة عالية مع ضمان", 1.50, 100, 20000, "smm"),
                (cat_map["خدمات تيليجرام (أعضاء ومشاهدات)"], "أعضاء قنوات ومجموعات تليجرام [ثابتين]", "إضافة سريعة وأعضاء حسابات حقيقية", 0.90, 100, 25000, "smm"),
                (cat_map["شحن ألعاب (شدات ببجي وفري فاير)"], "شحن 60 شدة ببجي موبايل (UC)", "الشحن فوري عبر الـ ID الرسمي", 0.95, 1, 1, "manual"),
                (cat_map["شحن ألعاب (شدات ببجي وفري فاير)"], "شحن 325 شدة ببجي موبايل (UC)", "الشحن فوري عبر الـ ID الرسمي", 4.80, 1, 1, "manual")
            ]
            cursor.executemany("""
                INSERT INTO services (category_id, name, description, price, min_amount, max_amount, api_type)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, services)
            conn.commit()

    # User Management
    def get_or_create_user(self, telegram_id: int, username: Optional[str], first_name: Optional[str], referrer_id: Optional[int] = None) -> Dict[str, Any]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM users WHERE telegram_id = ?", (telegram_id,))
            user = cursor.fetchone()
            
            if user:
                cursor.execute(
                    "UPDATE users SET username = ?, first_name = ? WHERE telegram_id = ?",
                    (username, first_name, telegram_id)
                )
                conn.commit()
                return dict(user)

            # Check valid referrer
            actual_referrer = None
            if referrer_id and referrer_id != telegram_id:
                cursor.execute("SELECT telegram_id FROM users WHERE telegram_id = ?", (referrer_id,))
                if cursor.fetchone():
                    actual_referrer = referrer_id

            # Generate next sequential account_id
            cursor.execute("SELECT COALESCE(MAX(account_id), 1000) + 1 FROM users")
            next_account_id = cursor.fetchone()[0]

            cursor.execute("""
                INSERT INTO users (telegram_id, account_id, username, first_name, balance, referred_by)
                VALUES (?, ?, ?, ?, 0.0, ?)
            """, (telegram_id, next_account_id, username, first_name, actual_referrer))
            conn.commit()

            # Reward referrer if applicable
            if actual_referrer:
                cursor.execute(
                    "UPDATE users SET balance = balance + ? WHERE telegram_id = ?",
                    (REFERRAL_REWARD, actual_referrer)
                )
                conn.commit()

            cursor.execute("SELECT * FROM users WHERE telegram_id = ?", (telegram_id,))
            return dict(cursor.fetchone())

    def get_user(self, telegram_id: int) -> Optional[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM users WHERE telegram_id = ?", (telegram_id,))
            row = cursor.fetchone()
            return dict(row) if row else None

    def find_user_by_id_or_account(self, identifier: int) -> Optional[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM users WHERE telegram_id = ? OR account_id = ?", (identifier, identifier))
            row = cursor.fetchone()
            return dict(row) if row else None

    def update_balance(self, identifier: int, amount: float) -> Optional[Dict[str, Any]]:
        """Atomic balance update by either telegram_id or account_id. Returns updated user dict or None."""
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM users WHERE telegram_id = ? OR account_id = ?", (identifier, identifier))
            row = cursor.fetchone()
            if not row:
                return None
            
            new_balance = row["balance"] + amount
            if new_balance < 0:
                return None
            
            cursor.execute("UPDATE users SET balance = ? WHERE telegram_id = ?", (new_balance, row["telegram_id"]))
            conn.commit()
            
            cursor.execute("SELECT * FROM users WHERE telegram_id = ?", (row["telegram_id"],))
            return dict(cursor.fetchone())

    def get_all_users_count(self) -> int:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT COUNT(*) FROM users")
            return cursor.fetchone()[0]

    def get_all_user_ids(self) -> List[int]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT telegram_id FROM users WHERE is_banned = 0")
            return [row["telegram_id"] for row in cursor.fetchall()]

    def get_referral_stats(self, telegram_id: int) -> Dict[str, Any]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT COUNT(*) FROM users WHERE referred_by = ?", (telegram_id,))
            count = cursor.fetchone()[0]
            earnings = count * REFERRAL_REWARD
            return {"count": count, "earnings": earnings}

    # Catalog & Services
    def get_categories(self) -> List[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM categories WHERE is_active = 1")
            return [dict(r) for r in cursor.fetchall()]

    def get_category_by_id(self, category_id: int) -> Optional[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM categories WHERE id = ?", (category_id,))
            row = cursor.fetchone()
            return dict(row) if row else None

    def get_services_by_category(self, category_id: int) -> List[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM services WHERE category_id = ? AND is_active = 1", (category_id,))
            return [dict(r) for r in cursor.fetchall()]

    def get_service_by_id(self, service_id: int) -> Optional[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM services WHERE id = ?", (service_id,))
            row = cursor.fetchone()
            return dict(row) if row else None

    # Deposits
    def create_deposit(self, user_id: int, method: str, amount: float, receipt_file_id: str) -> int:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                INSERT INTO deposits (user_id, method, amount, receipt_file_id, status)
                VALUES (?, ?, ?, ?, 'pending')
            """, (user_id, method, amount, receipt_file_id))
            conn.commit()
            return cursor.lastrowid

    def get_deposit(self, deposit_id: int) -> Optional[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM deposits WHERE id = ?", (deposit_id,))
            row = cursor.fetchone()
            return dict(row) if row else None

    def approve_deposit(self, deposit_id: int) -> Optional[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM deposits WHERE id = ?", (deposit_id,))
            dep = cursor.fetchone()
            if not dep or dep["status"] != "pending":
                return None
            
            # Credit user balance atomically
            cursor.execute("UPDATE deposits SET status = 'approved' WHERE id = ?", (deposit_id,))
            cursor.execute("UPDATE users SET balance = balance + ? WHERE telegram_id = ?", (dep["amount"], dep["user_id"]))
            conn.commit()
            return dict(dep)

    def reject_deposit(self, deposit_id: int) -> Optional[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM deposits WHERE id = ?", (deposit_id,))
            dep = cursor.fetchone()
            if not dep or dep["status"] != "pending":
                return None
            
            cursor.execute("UPDATE deposits SET status = 'rejected' WHERE id = ?", (deposit_id,))
            conn.commit()
            return dict(dep)

    # Orders
    def create_order(self, user_id: int, service_id: int, target_link: str, quantity: int, cost: float) -> Optional[int]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT balance FROM users WHERE telegram_id = ?", (user_id,))
            user = cursor.fetchone()
            if not user or user["balance"] < cost:
                return None

            # Deduct balance & create order in single transaction
            cursor.execute("UPDATE users SET balance = balance - ? WHERE telegram_id = ?", (cost, user_id))
            cursor.execute("""
                INSERT INTO orders (user_id, service_id, target_link, quantity, cost, status)
                VALUES (?, ?, ?, ?, ?, 'processing')
            """, (user_id, service_id, target_link, quantity, cost))
            conn.commit()
            return cursor.lastrowid

    def get_user_orders(self, user_id: int, limit: int = 10) -> List[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                SELECT o.*, s.name as service_name 
                FROM orders o 
                JOIN services s ON o.service_id = s.id 
                WHERE o.user_id = ? 
                ORDER BY o.id DESC 
                LIMIT ?
            """, (user_id, limit))
            return [dict(r) for r in cursor.fetchall()]

    def get_total_stats(self) -> Dict[str, Any]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT COUNT(*) FROM users")
            total_users = cursor.fetchone()[0]
            cursor.execute("SELECT COUNT(*), COALESCE(SUM(cost), 0.0) FROM orders")
            orders_row = cursor.fetchone()
            cursor.execute("SELECT COUNT(*), COALESCE(SUM(amount), 0.0) FROM deposits WHERE status = 'approved'")
            deposits_row = cursor.fetchone()
            return {
                "total_users": total_users,
                "total_orders": orders_row[0],
                "orders_volume": orders_row[1],
                "approved_deposits": deposits_row[0],
                "deposits_volume": deposits_row[1]
            }

    # Settings Management
    def get_setting(self, key: str, default: str = "") -> str:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT value FROM settings WHERE key = ?", (key,))
            row = cursor.fetchone()
            return row["value"] if row else default

    def set_setting(self, key: str, value: str):
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """, (key, value))
            conn.commit()

    # Dynamic Category Management
    def add_category(self, name: str, icon: str = "📁") -> int:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("INSERT INTO categories (name, icon, is_active) VALUES (?, ?, 1)", (name, icon))
            conn.commit()
            return cursor.lastrowid

    def delete_category(self, category_id: int) -> bool:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("UPDATE categories SET is_active = 0 WHERE id = ?", (category_id,))
            conn.commit()
            return cursor.rowcount > 0

    def get_all_categories_admin(self) -> List[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM categories ORDER BY id ASC")
            return [dict(r) for r in cursor.fetchall()]

    # Dynamic Payment Methods
    def get_payment_methods(self) -> Dict[str, Dict[str, str]]:
        import json
        from config import PAYMENT_METHODS
        raw = self.get_setting("custom_payment_methods", "")
        if raw:
            try:
                return json.loads(raw)
            except Exception:
                pass
        return PAYMENT_METHODS

    def save_payment_methods(self, methods: Dict[str, Dict[str, str]]):
        import json
        self.set_setting("custom_payment_methods", json.dumps(methods, ensure_ascii=False))

    # Dynamic Services Management
    def add_service(self, category_id: int, name: str, description: str, price: float, min_amount: int = 1, max_amount: int = 100000, api_type: str = "manual") -> int:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                INSERT INTO services (category_id, name, description, price, min_amount, max_amount, api_type, is_active)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1)
            """, (category_id, name, description, price, min_amount, max_amount, api_type))
            conn.commit()
            return cursor.lastrowid

    def update_service_price(self, service_id: int, new_price: float) -> bool:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("UPDATE services SET price = ? WHERE id = ?", (new_price, service_id))
            conn.commit()
            return cursor.rowcount > 0

    def delete_service(self, service_id: int) -> bool:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("UPDATE services SET is_active = 0 WHERE id = ?", (service_id,))
            conn.commit()
            return cursor.rowcount > 0

    def get_all_services_admin(self) -> List[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                SELECT s.*, c.name as category_name, c.icon as category_icon
                FROM services s
                JOIN categories c ON s.category_id = c.id
                WHERE s.is_active = 1
                ORDER BY s.category_id ASC, s.id ASC
            """)
            return [dict(r) for r in cursor.fetchall()]

    def toggle_user_ban(self, identifier: int) -> Optional[int]:
        """Toggles ban status for user. Returns new status (0 or 1), or None if not found."""
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT telegram_id, is_banned FROM users WHERE telegram_id = ? OR account_id = ?", (identifier, identifier))
            row = cursor.fetchone()
            if not row:
                return None
            new_status = 1 if row["is_banned"] == 0 else 0
            cursor.execute("UPDATE users SET is_banned = ? WHERE telegram_id = ?", (new_status, row["telegram_id"]))
            conn.commit()
            return new_status

    # Dynamic Required Channels Management
    def get_required_channels(self) -> List[Dict[str, Any]]:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT * FROM required_channels WHERE is_active = 1 ORDER BY id ASC")
            return [dict(r) for r in cursor.fetchall()]

    def add_required_channel(self, channel_id: str, title: str, invite_link: str) -> int:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                INSERT INTO required_channels (channel_id, title, invite_link, is_active)
                VALUES (?, ?, ?, 1)
            """, (str(channel_id).strip(), title.strip(), invite_link.strip()))
            conn.commit()
            return cursor.lastrowid

    def delete_required_channel(self, channel_db_id: int) -> bool:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("UPDATE required_channels SET is_active = 0 WHERE id = ?", (channel_db_id,))
            conn.commit()
            return cursor.rowcount > 0

db = Database()
