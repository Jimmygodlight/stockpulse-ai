"""V7 fraction of unallocated daily capital invested in SPY."""


def dynamic(state):
    """Use breadth, trend and annualized volatility at each signal close."""
    vol = state["volatility"]
    breadth = state["breadth"]
    moderate = (
        state["above_200"].eq(True) & breadth.between(0.40, 1) & vol.between(0, 0.25)
    ).fillna(False)
    strong = moderate & breadth.ge(0.50) & vol.le(0.20)
    fraction = (0.25 * moderate.astype(float)).mask(strong, 0.50)
    return fraction.rename("residual_fraction")
