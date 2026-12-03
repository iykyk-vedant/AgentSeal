from sample import is_even

assert is_even(0) is True
assert is_even(2) is True
assert is_even(-4) is True
assert is_even(1) is False
assert is_even(-3) is False
print("PASS: is_even handles zero, positive, negative, even and odd integers")
