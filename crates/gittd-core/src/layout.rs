use serde::{Deserialize, Serialize};

pub const PALETTE_SIZE: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeType {
    Straight,
    Merge,
    Branch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphEdge {
    pub from_lane: usize,
    pub to_lane: usize,
    pub to_sha: String,
    pub color_index: usize,
    pub edge_type: EdgeType,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayoutInput {
    pub sha: String,
    pub parents: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeLayout {
    pub lane: usize,
    pub color_index: usize,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GraphLayoutResult {
    pub nodes: Vec<NodeLayout>,
    pub max_lanes: usize,
}

#[derive(Debug, Clone)]
struct LaneSlot {
    expected_sha: String,
    color_index: usize,
}

/// Computes GitKraken-style swimlane positions, colors, and outgoing edges for a topologically ordered DAG.
pub fn compute_layout(commits: &[LayoutInput]) -> GraphLayoutResult {
    if commits.is_empty() {
        return GraphLayoutResult {
            nodes: Vec::new(),
            max_lanes: 0,
        };
    }

    let mut active_lanes: Vec<Option<LaneSlot>> = Vec::new();
    let mut next_color: usize = 0;
    let mut max_lanes: usize = 1;
    let mut nodes = Vec::with_capacity(commits.len());

    let alloc_color = |counter: &mut usize| -> usize {
        let c = *counter % PALETTE_SIZE;
        *counter += 1;
        c
    };

    for commit in commits {
        // 1. Find the lane expecting this commit, or open a new branch-tip lane.
        let (my_lane, my_color) = if let Some(idx) = active_lanes
            .iter()
            .position(|slot| slot.as_ref().is_some_and(|s| s.expected_sha == commit.sha))
        {
            let color = active_lanes[idx]
                .as_ref()
                .map(|s| s.color_index)
                .unwrap_or_else(|| alloc_color(&mut next_color));
            (idx, color)
        } else {
            let color = alloc_color(&mut next_color);
            let idx = allocate_free_lane(&mut active_lanes);
            (idx, color)
        };

        max_lanes = max_lanes.max(my_lane + 1);

        // Clear current slot; parents will re-populate or close it.
        active_lanes[my_lane] = None;

        let mut edges = Vec::with_capacity(commit.parents.len());

        for (p_idx, parent_sha) in commit.parents.iter().enumerate() {
            if p_idx == 0 {
                // First parent continues straight if no other lane already expects it;
                // otherwise this branch converges into the existing lane.
                if let Some(existing_lane) = find_expected_lane(&active_lanes, parent_sha) {
                    edges.push(GraphEdge {
                        from_lane: my_lane,
                        to_lane: existing_lane,
                        to_sha: parent_sha.clone(),
                        color_index: my_color,
                        edge_type: EdgeType::Branch,
                    });
                    max_lanes = max_lanes.max(existing_lane + 1);
                } else {
                    active_lanes[my_lane] = Some(LaneSlot {
                        expected_sha: parent_sha.clone(),
                        color_index: my_color,
                    });
                    edges.push(GraphEdge {
                        from_lane: my_lane,
                        to_lane: my_lane,
                        to_sha: parent_sha.clone(),
                        color_index: my_color,
                        edge_type: EdgeType::Straight,
                    });
                }
            } else {
                // Merge / octopus-merge parent: point to existing lane or allocate a new lane.
                if let Some(existing_lane) = find_expected_lane(&active_lanes, parent_sha) {
                    let merge_color = active_lanes[existing_lane]
                        .as_ref()
                        .map(|s| s.color_index)
                        .unwrap_or(my_color);
                    edges.push(GraphEdge {
                        from_lane: my_lane,
                        to_lane: existing_lane,
                        to_sha: parent_sha.clone(),
                        color_index: merge_color,
                        edge_type: EdgeType::Merge,
                    });
                    max_lanes = max_lanes.max(existing_lane + 1);
                } else {
                    let merge_color = alloc_color(&mut next_color);
                    let target_lane = allocate_free_lane(&mut active_lanes);
                    active_lanes[target_lane] = Some(LaneSlot {
                        expected_sha: parent_sha.clone(),
                        color_index: merge_color,
                    });
                    edges.push(GraphEdge {
                        from_lane: my_lane,
                        to_lane: target_lane,
                        to_sha: parent_sha.clone(),
                        color_index: merge_color,
                        edge_type: EdgeType::Merge,
                    });
                    max_lanes = max_lanes.max(target_lane + 1);
                }
            }
        }

        // Compact trailing empty lanes while keeping active lane indices stable.
        while active_lanes.last().is_some_and(Option::is_none) {
            active_lanes.pop();
        }
        max_lanes = max_lanes.max(active_lanes.len());

        nodes.push(NodeLayout {
            lane: my_lane,
            color_index: my_color,
            edges,
        });
    }

    GraphLayoutResult { nodes, max_lanes }
}

fn find_expected_lane(active_lanes: &[Option<LaneSlot>], sha: &str) -> Option<usize> {
    active_lanes
        .iter()
        .position(|slot| slot.as_ref().is_some_and(|s| s.expected_sha == sha))
}

fn allocate_free_lane(active_lanes: &mut Vec<Option<LaneSlot>>) -> usize {
    if let Some(idx) = active_lanes.iter().position(Option::is_none) {
        idx
    } else {
        active_lanes.push(None);
        active_lanes.len() - 1
    }
}
