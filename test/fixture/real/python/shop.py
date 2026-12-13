from dataclasses import dataclass


@dataclass
class Order:
    """An order of one item."""

    item: str
    count: int = 1

    def total(self, price: float) -> float:
        return price * self.count


def checkout(order: Order) -> float:
    return order.total(2.5)
