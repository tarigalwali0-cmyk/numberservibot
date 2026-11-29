import httpx
import logging
from typing import Dict, Any, Optional, List
from database.db import db

logger = logging.getLogger(__name__)

class JustAnotherPanelClient:
    """JustAnotherPanel (justanotherpanel.com) SMM API v2 Client."""
    def __init__(self):
        self.api_url = "https://justanotherpanel.com/api/v2"

    def get_api_key(self) -> str:
        return db.get_setting("jap_api_key", "").strip()

    def set_api_key(self, api_key: str):
        db.set_setting("jap_api_key", api_key.strip())

    async def get_balance(self) -> Optional[float]:
        """Fetches live balance from JustAnotherPanel."""
        api_key = self.get_api_key()
        if not api_key:
            return None
        payload = {"key": api_key, "action": "balance"}
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                res = await client.post(self.api_url, data=payload)
                data = res.json()
                if "balance" in data:
                    return float(data["balance"])
                logger.error(f"JAP get_balance error response: {data}")
                return None
        except Exception as e:
            logger.error(f"JAP get_balance request failed: {e}")
            return None

    async def get_services(self) -> List[Dict[str, Any]]:
        """Fetches all services offered by JustAnotherPanel."""
        api_key = self.get_api_key()
        if not api_key:
            return []
        payload = {"key": api_key, "action": "services"}
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                res = await client.post(self.api_url, data=payload)
                data = res.json()
                if isinstance(data, list):
                    return data
                return []
        except Exception as e:
            logger.error(f"JAP get_services failed: {e}")
            return []

    async def add_order(self, service_id: str, link: str, quantity: int) -> Optional[int]:
        """Submits an order automatically to JustAnotherPanel."""
        api_key = self.get_api_key()
        if not api_key:
            return None
        payload = {
            "key": api_key,
            "action": "add",
            "service": str(service_id),
            "link": link,
            "quantity": str(quantity)
        }
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                res = await client.post(self.api_url, data=payload)
                data = res.json()
                if "order" in data:
                    return int(data["order"])
                logger.error(f"JAP add_order response: {data}")
                return None
        except Exception as e:
            logger.error(f"JAP add_order request failed: {e}")
            return None

    async def get_status(self, order_id: int) -> Dict[str, Any]:
        """Fetches status of an existing order on JustAnotherPanel."""
        api_key = self.get_api_key()
        if not api_key:
            return {"status": "unknown"}
        payload = {"key": api_key, "action": "status", "order": str(order_id)}
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                res = await client.post(self.api_url, data=payload)
                return res.json()
        except Exception as e:
            logger.error(f"JAP get_status failed: {e}")
            return {"status": "error"}

smm_client = JustAnotherPanelClient()
