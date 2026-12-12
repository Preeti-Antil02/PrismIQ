import os
import sys
from contextlib import contextmanager
from unittest.mock import patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from src import api


def test_background_pipeline_worker_triggers_post_sweep_reviews():
    """Successful pipeline sweep triggers best-effort public review collection."""
    collected_calls = []

    @contextmanager
    def fake_lock():
        yield

    with (
        patch.object(api, "pipeline_concurrency_lock", fake_lock),
        patch("src.workflow.run_progressive_pipeline") as mock_pipeline,
        patch.object(
            api,
            "_collect_public_reviews_after_sweep",
            side_effect=lambda tid: collected_calls.append(tid),
        ),
    ):
        api._background_pipeline_worker("tenant-123", is_first_run=True, sources=None)

    mock_pipeline.assert_called_once_with(
        tenant_id="tenant-123",
        is_first_run=True,
        sources=None,
    )
    assert collected_calls == ["tenant-123"]


def test_background_pipeline_worker_skips_reviews_on_lock_conflict():
    """Lock contention skips both pipeline and post-sweep review collection."""
    collected_calls = []

    @contextmanager
    def conflict_lock():
        raise api.ConcurrencyLockError("busy")
        yield  # pragma: no cover

    with (
        patch.object(api, "pipeline_concurrency_lock", conflict_lock),
        patch.object(
            api,
            "_collect_public_reviews_after_sweep",
            side_effect=lambda tid: collected_calls.append(tid),
        ),
    ):
        api._background_pipeline_worker("tenant-456")

    assert collected_calls == []


def test_collect_public_reviews_after_sweep_creates_job_and_handles_errors():
    """Creates a review_collect job, runs collector, and swallows collector errors."""
    with (
        patch("src.batch2_storage.create_ingestion_job", return_value={"id": "job-99"}) as mock_create_job,
        patch("src.review_collector_service.run_review_collection_job") as mock_collect,
    ):
        api._collect_public_reviews_after_sweep("tenant-abc")

    mock_create_job.assert_called_once_with(
        tenant_id="tenant-abc",
        job_type="review_collect",
        total_rows=0,
        metadata={"sources": ["reddit", "tavily"], "trigger": "pipeline_sweep"},
    )
    mock_collect.assert_called_once_with(
        tenant_id="tenant-abc",
        competitors=None,
        sources=["reddit", "tavily"],
        job_id="job-99",
    )

    # Error resilience: collector failure must not raise out of _collect_public_reviews_after_sweep
    with (
        patch("src.batch2_storage.create_ingestion_job", return_value={"id": "job-100"}),
        patch("src.review_collector_service.run_review_collection_job", side_effect=RuntimeError("network down")),
    ):
        api._collect_public_reviews_after_sweep("tenant-abc")
