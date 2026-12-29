//! CampusMap module endpoints (Phase G).
//!
//! GET /campus/buildings -> static catalog of campus landmarks with
//!                          coordinates + tips (also used by Campus Guessr
//!                          as the guess picker).

use axum::{extract::State, Json};
use serde::Serialize;

use crate::db::DbPool;

struct BuildingDef {
    id: &'static str,
    name: &'static str,
    category: &'static str,
    description: &'static str,
    lat: f64,
    lng: f64,
    tips: [&'static str; 2],
}

/// Verified OpenStreetMap coordinates for Chandigarh University, Gharuan (Mohali).
const BUILDINGS: [BuildingDef; 14] = [
    BuildingDef {
        id: "b-gate-1",
        name: "Gate 1 (Main Entrance)",
        category: "landmark",
        description: "Primary entrance to Chandigarh University campus on NH-05.",
        lat: 30.7716519,
        lng: 76.5797157,
        tips: ["ID card check is enforced at peak hours", "Auto & bus stand is right outside"],
    },
    BuildingDef {
        id: "b-a1",
        name: "Block A1",
        category: "academics",
        description: "Academic Block A1 near the main entrance plaza.",
        lat: 30.7717247,
        lng: 76.5783692,
        tips: ["Ground floor has the exam notice board", "Closest academic block to Gate 1"],
    },
    BuildingDef {
        id: "b-a2",
        name: "Block A2",
        category: "academics",
        description: "Academic Block A2 with lecture halls and department offices.",
        lat: 30.7696951,
        lng: 76.5794440,
        tips: ["Use the side staircase during 11am rush", "Near Fountain Park walkway"],
    },
    BuildingDef {
        id: "b-a3",
        name: "Block A3",
        category: "academics",
        description: "Academic Block A3 housing engineering classrooms and labs.",
        lat: 30.7689424,
        lng: 76.5787112,
        tips: ["Walk straight west toward B-blocks", "Quiet study corners on upper floors"],
    },
    BuildingDef {
        id: "b-b1",
        name: "Block B1",
        category: "academics",
        description: "Central B-series academic block with lecture halls and faculty cabins.",
        lat: 30.7697852,
        lng: 76.5758372,
        tips: ["Labs are on floors 2 and 3", "Connected to B2 and B3 corridors"],
    },
    BuildingDef {
        id: "b-b2",
        name: "Block B2",
        category: "academics",
        description: "Academic Block B2 between B1 and B3.",
        lat: 30.7690952,
        lng: 76.5758725,
        tips: ["Faculty cabins line the top corridor", "Quick shortcut to workshops"],
    },
    BuildingDef {
        id: "b-b3",
        name: "Block B3",
        category: "academics",
        description: "Academic Block B3 near the workshops area.",
        lat: 30.7687547,
        lng: 76.5759107,
        tips: ["Directly east of B4", "Peak crowd between periods"],
    },
    BuildingDef {
        id: "b-c1",
        name: "Block C1",
        category: "academics",
        description: "Academic Block C1 on the southern side of the academic spine.",
        lat: 30.7669586,
        lng: 76.5762127,
        tips: ["Close to Tagore Hostel", "Check room numbers before climbing"],
    },
    BuildingDef {
        id: "b-d6-library",
        name: "Block D6 (Star Library)",
        category: "study",
        description: "Star Library in Block D6 — reading halls, book stacks and quiet study zones.",
        lat: 30.7715193,
        lng: 76.5694573,
        tips: ["Fills up fast in exam weeks — arrive early", "Carry your student ID for entry"],
    },
    BuildingDef {
        id: "b-hr-cafe",
        name: "HR Cafe",
        category: "food",
        description: "Popular campus cafe near the D-blocks for snacks, coffee and quick meals.",
        lat: 30.7712358,
        lng: 76.5702397,
        tips: ["Peak rush is 1pm–2pm", "Great hangout between D-block lectures"],
    },
    BuildingDef {
        id: "b-fountain-park",
        name: "Fountain Park",
        category: "landmark",
        description: "Central green park and plaza near the A and B blocks.",
        lat: 30.7697293,
        lng: 76.5773718,
        tips: ["Common meetup spot between classes", "Shaded benches on the north edge"],
    },
    BuildingDef {
        id: "b-sports",
        name: "Sports Complex",
        category: "sports",
        description: "Outdoor grounds, courts and indoor sports complex on the west side.",
        lat: 30.7686843,
        lng: 76.5689825,
        tips: ["Track is open till late evening", "Indoor gym needs a student ID card"],
    },
    BuildingDef {
        id: "b-sbi",
        name: "State Bank of India (SBI)",
        category: "admin",
        description: "On-campus SBI branch and ATM near the central walkway.",
        lat: 30.7707072,
        lng: 76.5764588,
        tips: ["ATM queue peaks around lunch", "Banking hours are 10am–4pm weekdays"],
    },
    BuildingDef {
        id: "b-hostels-nc",
        name: "NC Hostel Blocks (1–6)",
        category: "residence",
        description: "Student residence blocks NC 1 through NC 6 on the south campus.",
        lat: 30.76429,
        lng: 76.57445,
        tips: ["Zakir A–D hostels are immediately west", "Mess timings: 7:30am, 1pm, 8pm"],
    },
];

#[derive(Serialize)]
pub struct BuildingDto {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub lat: f64,
    pub lng: f64,
    pub tips: Vec<String>,
}

#[derive(Serialize)]
pub struct CenterDto {
    pub lat: f64,
    pub lng: f64,
}

#[derive(Serialize)]
pub struct BuildingsResponse {
    pub campus: String,
    pub center: CenterDto,
    pub buildings: Vec<BuildingDto>,
}

/// GET /campus/buildings — public catalog, no auth required.
pub async fn buildings(State(_db): State<DbPool>) -> Json<BuildingsResponse> {
    let buildings: Vec<BuildingDto> = BUILDINGS
        .iter()
        .map(|b| BuildingDto {
            id: b.id.to_string(),
            name: b.name.to_string(),
            category: b.category.to_string(),
            description: b.description.to_string(),
            lat: b.lat,
            lng: b.lng,
            tips: b.tips.iter().map(|t| t.to_string()).collect(),
        })
        .collect();

    Json(BuildingsResponse {
        campus: "Chandigarh University".to_string(),
        center: CenterDto {
            lat: 30.7687,
            lng: 76.5765,
        },
        buildings,
    })
}

/// Public building catalog as JSON (reused by the public share page payload).
pub(crate) fn catalog_json() -> serde_json::Value {
    let buildings: Vec<serde_json::Value> = BUILDINGS
        .iter()
        .map(|b| {
            serde_json::json!({
                "id": b.id,
                "name": b.name,
                "category": b.category,
                "description": b.description,
                "lat": b.lat,
                "lng": b.lng,
                "tips": b.tips,
            })
        })
        .collect();
    serde_json::json!({
        "campus": "Chandigarh University",
        "center": { "lat": 30.7687, "lng": 76.5765 },
        "buildings": buildings,
    })
}
