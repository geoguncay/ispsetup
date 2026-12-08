import pytest

from app.services.router.operation_profiles import PROFILES, check_compatibility, profile_for


@pytest.mark.parametrize("profile", PROFILES, ids=lambda p: p.key)
def test_every_profile_is_valid_and_recognized(profile):
    result = check_compatibility(profile.security_mode, profile.traffic_accounting, profile.speed_control_type)
    assert result["valid"] is True
    assert result["profile"] == profile.key


def test_pcq_with_queue_accounting_is_an_error():
    result = check_compatibility("none_api", "queue_accounting", "pcq_addresslist")
    assert result["valid"] is False
    assert "PCQ" in result["errors"][0]


def test_queue_accounting_without_speed_control_is_an_error():
    assert check_compatibility("none_api", "queue_accounting", "none")["valid"] is False


def test_ppp_only_with_queues_warns_but_is_allowed():
    result = check_compatibility("ppp_api", "traffic_flow", "simple_queues")
    assert result["valid"] is True
    assert any("perfil PPP" in w for w in result["warnings"])
    assert result["profile"] is None


def test_traffic_none_warns():
    result = check_compatibility("none_api", "none", "simple_queues")
    assert result["valid"] is True and result["warnings"]


def test_custom_combination_has_no_profile():
    assert profile_for("none_api", "traffic_flow", "dhcp_lease_dynamic") is None


def test_own_speed_control_profile_does_not_manage_queues():
    profile = next(p for p in PROFILES if p.key == "own_speed_control")
    assert profile.speed_control_type == "none"
    assert profile.traffic_accounting == "traffic_flow"
    assert check_compatibility("none_api", "traffic_flow", "none")["profile"] == "own_speed_control"
