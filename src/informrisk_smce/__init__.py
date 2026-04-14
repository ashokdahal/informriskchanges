"""INFORM-style Spatial Multi-Criteria Evaluation toolkit."""

from .defaults import default_smce_config
from .spatial import compute_inform_indices, load_spatial

__all__ = ["default_smce_config", "compute_inform_indices", "load_spatial"]
