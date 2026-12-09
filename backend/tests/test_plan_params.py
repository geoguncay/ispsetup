from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from app.services.router.plan_params import (
    burst_duration_seconds,
    burst_is_configured,
    plan_burst_kwargs,
    validate_burst,
)
from app.services.router.pppoe import sync_pppoe_profile_in_router
from app.services.router.queue import sync_client_queue


def test_burst_duration_matches_the_documented_formula():
    # 5M x 16 s / 20M = 4 s
    assert burst_duration_seconds(5000, 16, 20000) == 4


def test_validate_burst_cases():
    assert validate_burst(5000, 10000, None, None, None, None, None) == []
    assert validate_burst(5000, 10000, 10000, 20000, 2500, 5000, 16) == []
    assert validate_burst(5000, 10000, 10000, None, 2500, 5000, 16)  # incompleta
    assert validate_burst(5000, 10000, 5000, 20000, 2500, 5000, 16)  # ráfaga <= velocidad
    assert validate_burst(5000, 10000, 10000, 20000, 6000, 5000, 16)  # umbral > velocidad


def test_plan_burst_kwargs_defaults_to_none_for_legacy_plans():
    assert plan_burst_kwargs(SimpleNamespace()) == {
        'burst_limit_up': None, 'burst_limit_down': None, 'burst_time': None,
    }


def _router():
    return SimpleNamespace(
        name='r', settings_configured=True, resource_config=None,
        speed_control_type='simple_queues', parent_queue=None, address_list=None,
    )


@patch("app.services.router.queue.router_pool.connect_to")
def test_simple_queue_gets_burst_limit_threshold_and_time(mock_connect):
    api = MagicMock()
    api.path.return_value.select.return_value.where.return_value = []
    mock_connect.return_value.__enter__.return_value = api

    sync_client_queue(
        router=_router(), client_name='Juan', ip='192.168.1.5', speed_up=5000, speed_down=10000,
        plan_name='P', burst_threshold_up=2500, burst_threshold_down=5000,
        burst_limit_up=10000, burst_limit_down=20000, burst_time=16, parent='none',
    )

    params = next(c.kwargs for c in api.call_args_list if c.args[0] == '/queue/simple/add' and c.kwargs.get('target') == '192.168.1.5/32')
    assert params['burst-limit'] == '10000k/20000k'
    assert params['burst-threshold'] == '2500k/5000k'
    assert params['burst-time'] == '16s/16s'


@patch("app.services.router.queue.router_pool.connect_to")
def test_simple_queue_without_complete_burst_clears_burst(mock_connect):
    api = MagicMock()
    api.path.return_value.select.return_value.where.return_value = []
    mock_connect.return_value.__enter__.return_value = api

    sync_client_queue(
        router=_router(), client_name='Juan', ip='192.168.1.5', speed_up=5000, speed_down=10000,
        plan_name='P', burst_threshold_up=2500, burst_threshold_down=5000, parent='none',
    )

    params = next(c.kwargs for c in api.call_args_list if c.args[0] == '/queue/simple/add' and c.kwargs.get('target') == '192.168.1.5/32')
    assert (params['burst-limit'], params['burst-threshold'], params['burst-time']) == ('0/0', '0/0', '0s/0s')


@patch("app.services.router.pppoe.router_pool.connect_to")
def test_pppoe_profile_rate_limit_includes_burst(mock_connect):
    api = MagicMock()
    api.path.return_value.select.return_value.where.return_value = []
    mock_connect.return_value.__enter__.return_value = api
    plan = SimpleNamespace(
        name='Plan', speed_up_kbps=5000, speed_down_kbps=10000, speed_up_mbps=5, speed_down_mbps=10,
        burst_limit_up_kbps=10000, burst_limit_down_kbps=20000,
        burst_threshold_up_kbps=2500, burst_threshold_down_kbps=5000, burst_time_seconds=16,
    )

    sync_pppoe_profile_in_router(_router(), plan)

    add = next(c.kwargs for c in api.call_args_list if c.args[0] == '/ppp/profile/add')
    assert add['rate-limit'] == '5000k/10000k 10000k/20000k 2500k/5000k 16/16'
