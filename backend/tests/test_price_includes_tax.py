"""Modo de precio por plan / servicio personalizado (price_includes_tax)."""
from app.services.billing_cycle import item_price


class _Item:
    def __init__(self, price, includes):
        self.price = price
        self.price_includes_tax = includes


def test_item_price_included_is_unchanged():
    assert item_price(_Item(25.0, True), 15.0) == 25.0


def test_item_price_excluded_adds_tax():
    assert item_price(_Item(25.0, False), 15.0) == 28.75


def test_item_price_defaults_to_included_without_attribute():
    class Bare:
        price = 10.0

    assert item_price(Bare(), 15.0) == 10.0
