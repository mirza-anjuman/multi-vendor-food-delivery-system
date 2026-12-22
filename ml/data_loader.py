"""MongoDB dataset extraction with explicit test-record filtering and provenance tracking."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

from pymongo import MongoClient

# Patterns identifying automated test / demo screenshot records that must be excluded
TEST_ORDER_NUMBER_RE = re.compile(
    r"^(ORD-DEMO-|ORD-REF-|ORD-TEST-|ORD-GRP-SEED-|TEST-)", re.IGNORECASE
)
TEST_EMAIL_RE = re.compile(
    r"^(host|guest\d*)\.group@seed\.com$|@test\.com$|@example\.com$", re.IGNORECASE
)
SEEDED_EMAIL_RE = re.compile(r"@seed\.com$", re.IGNORECASE)
SEEDED_ORDER_RE = re.compile(r"^(SEED-|ORD-CUST-)", re.IGNORECASE)


@dataclass
class CatalogItem:
    item_id: str
    restaurant_id: str
    restaurant_name: str
    name: str
    description: str
    category_name: str
    cuisine_types: list[str]
    dietary_tags: list[str]
    price: float
    is_popular: bool
    is_available: bool
    restaurant_rating: float = 0.0


@dataclass
class OrderInteraction:
    order_id: str
    order_number: str
    user_id: str
    restaurant_id: str
    item_ids: list[str]
    created_at: datetime
    is_seeded: bool


@dataclass
class DatasetProvenance:
    database_name: str
    total_orders_in_db: int = 0
    excluded_test_orders: int = 0
    excluded_cancelled_orders: int = 0
    excluded_orphan_item_orders: int = 0
    valid_orders: int = 0
    seeded_valid_orders: int = 0
    real_valid_orders: int = 0
    seeded_share_pct: float = 0.0
    total_catalog_items: int = 0
    total_restaurants: int = 0
    unique_users_in_valid_orders: int = 0
    repeat_users_2plus_orders: int = 0
    multi_item_valid_orders: int = 0
    date_range_min: str | None = None
    date_range_max: str | None = None
    exclusion_rules: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "database_name": self.database_name,
            "total_orders_in_db": self.total_orders_in_db,
            "excluded_test_orders": self.excluded_test_orders,
            "excluded_cancelled_orders": self.excluded_cancelled_orders,
            "excluded_orphan_item_orders": self.excluded_orphan_item_orders,
            "valid_orders": self.valid_orders,
            "seeded_valid_orders": self.seeded_valid_orders,
            "real_valid_orders": self.real_valid_orders,
            "seeded_share_pct": round(self.seeded_share_pct, 2),
            "total_catalog_items": self.total_catalog_items,
            "total_restaurants": self.total_restaurants,
            "unique_users_in_valid_orders": self.unique_users_in_valid_orders,
            "repeat_users_2plus_orders": self.repeat_users_2plus_orders,
            "multi_item_valid_orders": self.multi_item_valid_orders,
            "date_range_min": self.date_range_min,
            "date_range_max": self.date_range_max,
            "exclusion_rules": self.exclusion_rules,
        }


def parse_database_name(mongodb_uri: str) -> str:
    parsed = urlparse(mongodb_uri)
    db_name = (parsed.path or "").lstrip("/").split("?")[0]
    return db_name or "food-delivery-verify"


def is_test_generated_order(order_doc: dict[str, Any], user_email: str) -> bool:
    """Return True if an order came from automated E2E/API/unit tests or demo fixtures."""
    order_number = str(order_doc.get("orderNumber") or "")
    if TEST_ORDER_NUMBER_RE.match(order_number):
        return True
    if user_email and TEST_EMAIL_RE.search(user_email):
        return True
    # Group-order API/Playwright test runs generate ORD-MXM* under host.group@seed.com,
    # already caught above; catch any other explicit test group orders with synthetic emails.
    return False


def is_seeded_order(order_doc: dict[str, Any], user_email: str) -> bool:
    order_number = str(order_doc.get("orderNumber") or "")
    if SEEDED_ORDER_RE.match(order_number):
        return True
    if user_email and SEEDED_EMAIL_RE.search(user_email):
        return True
    return False


def load_dataset_from_mongo(
    mongodb_uri: str,
) -> tuple[list[CatalogItem], list[OrderInteraction], DatasetProvenance]:
    """Load catalog items and filtered chronological orders from MongoDB."""
    db_name = parse_database_name(mongodb_uri)
    client = MongoClient(mongodb_uri, serverSelectionTimeoutMS=5000)
    try:
        db = client[db_name]

        # 1. Restaurants
        restaurants: dict[str, dict[str, Any]] = {}
        for r in db["restaurants"].find(
            {"deletedAt": None},
            {
                "_id": 1,
                "name": 1,
                "cuisineType": 1,
                "rating": 1,
                "isActive": 1,
                "approvalStatus": 1,
                "isTemporarilyClosed": 1,
            },
        ):
            restaurants[str(r["_id"])] = r

        # 2. Categories
        categories: dict[str, str] = {}
        for c in db["menucategories"].find({}, {"_id": 1, "name": 1}):
            categories[str(c["_id"])] = str(c.get("name") or "")

        # 3. Menu Items
        catalog_items: list[CatalogItem] = []
        valid_item_ids: set[str] = set()
        for it in db["menuitems"].find(
            {"deletedAt": None},
            {
                "_id": 1,
                "restaurantId": 1,
                "categoryId": 1,
                "name": 1,
                "description": 1,
                "price": 1,
                "dietaryTags": 1,
                "isPopular": 1,
                "isAvailable": 1,
                "stockStatus": 1,
            },
        ):
            rid = str(it.get("restaurantId") or "")
            rest = restaurants.get(rid)
            if not rest:
                continue
            item_id = str(it["_id"])
            is_open_rest = (
                bool(rest.get("isActive", True))
                and rest.get("approvalStatus") == "approved"
                and not bool(rest.get("isTemporarilyClosed", False))
            )
            is_avail = (
                is_open_rest
                and bool(it.get("isAvailable", True))
                and it.get("stockStatus", "available") == "available"
            )
            rating_obj = rest.get("rating") or {}
            avg_rating = float(rating_obj.get("average") or 0.0)
            catalog_items.append(
                CatalogItem(
                    item_id=item_id,
                    restaurant_id=rid,
                    restaurant_name=str(rest.get("name") or ""),
                    name=str(it.get("name") or ""),
                    description=str(it.get("description") or ""),
                    category_name=categories.get(str(it.get("categoryId") or ""), ""),
                    cuisine_types=[str(x) for x in (rest.get("cuisineType") or [])],
                    dietary_tags=[str(x) for x in (it.get("dietaryTags") or [])],
                    price=float(it.get("price") or 0.0),
                    is_popular=bool(it.get("isPopular", False)),
                    is_available=is_avail,
                    restaurant_rating=avg_rating,
                )
            )
            valid_item_ids.add(item_id)

        # 4. User emails for test/seed classification
        user_emails: dict[str, str] = {}
        for u in db["users"].find({}, {"_id": 1, "email": 1}):
            user_emails[str(u["_id"])] = str(u.get("email") or "")

        # 5. Orders
        provenance = DatasetProvenance(
            database_name=db_name,
            total_catalog_items=len(catalog_items),
            total_restaurants=len(restaurants),
            exclusion_rules=[
                "Excluded orderNumber matching ^(ORD-DEMO-|ORD-REF-|ORD-TEST-|ORD-GRP-SEED-|TEST-)",
                "Excluded orders from automated test/demo accounts (host.group@seed.com, guest*.group@seed.com, *@test.com, *@example.com)",
                "Excluded orders with status == 'cancelled'",
                "Excluded orders containing zero valid catalog menuItemIds",
            ],
        )

        interactions: list[OrderInteraction] = []
        user_order_counts: dict[str, int] = {}

        cursor = db["orders"].find(
            {},
            {
                "_id": 1,
                "orderNumber": 1,
                "customerId": 1,
                "restaurantId": 1,
                "items.menuItemId": 1,
                "status": 1,
                "createdAt": 1,
            },
        ).sort("createdAt", 1)

        for doc in cursor:
            provenance.total_orders_in_db += 1
            uid = str(doc.get("customerId") or "")
            email = user_emails.get(uid, "")

            if is_test_generated_order(doc, email):
                provenance.excluded_test_orders += 1
                continue

            if str(doc.get("status") or "").lower() == "cancelled":
                provenance.excluded_cancelled_orders += 1
                continue

            raw_items = doc.get("items") or []
            item_ids = [
                str(i.get("menuItemId"))
                for i in raw_items
                if i.get("menuItemId") and str(i.get("menuItemId")) in valid_item_ids
            ]
            if not item_ids:
                provenance.excluded_orphan_item_orders += 1
                continue

            created_at = doc.get("createdAt")
            if not isinstance(created_at, datetime):
                created_at = datetime.now(timezone.utc)
            elif created_at.tzinfo is None:
                created_at = created_at.replace(tzinfo=timezone.utc)

            seeded = is_seeded_order(doc, email)
            interactions.append(
                OrderInteraction(
                    order_id=str(doc["_id"]),
                    order_number=str(doc.get("orderNumber") or ""),
                    user_id=uid,
                    restaurant_id=str(doc.get("restaurantId") or ""),
                    item_ids=item_ids,
                    created_at=created_at,
                    is_seeded=seeded,
                )
            )
            user_order_counts[uid] = user_order_counts.get(uid, 0) + 1
            if seeded:
                provenance.seeded_valid_orders += 1
            else:
                provenance.real_valid_orders += 1
            if len(set(item_ids)) >= 2:
                provenance.multi_item_valid_orders += 1

        provenance.valid_orders = len(interactions)
        provenance.seeded_share_pct = (
            (provenance.seeded_valid_orders / provenance.valid_orders) * 100.0
            if provenance.valid_orders > 0
            else 0.0
        )
        provenance.unique_users_in_valid_orders = len(user_order_counts)
        provenance.repeat_users_2plus_orders = sum(
            1 for cnt in user_order_counts.values() if cnt >= 2
        )
        if interactions:
            provenance.date_range_min = interactions[0].created_at.isoformat()
            provenance.date_range_max = interactions[-1].created_at.isoformat()

        return catalog_items, interactions, provenance
    finally:
        client.close()
