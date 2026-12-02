data::generate_regulation_meta!();

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_regulation_mc_archaludon_move_removals() {
        // Archaludon in M-A and M-B should have Mirror Coat (243) and Metal Burst (368)
        assert!(is_move_allowed("archaludon", 243, Regulation::MA));
        assert!(is_move_allowed("archaludon", 368, Regulation::MA));
        assert!(is_move_allowed("archaludon", 243, Regulation::MB));
        assert!(is_move_allowed("archaludon", 368, Regulation::MB));

        // In M-C, Archaludon loses Mirror Coat (243) and Metal Burst (368)
        assert!(!is_move_allowed("archaludon", 243, Regulation::MC));
        assert!(!is_move_allowed("archaludon", 368, Regulation::MC));

        // Other moves (e.g. Draco Meteor: 434 or Flash Cannon: 430) should remain allowed
        let mc_moves = get_pokemon_moves("archaludon", Regulation::MC).expect("archaludon moves");
        assert!(!mc_moves.contains(&243));
        assert!(!mc_moves.contains(&368));
    }

    #[test]
    fn test_regulation_mc_politoed_move_removals() {
        // Politoed in M-A and M-B should have Pound (1)
        assert!(is_move_allowed("politoed", 1, Regulation::MA));
        assert!(is_move_allowed("politoed", 1, Regulation::MB));

        // In M-C, Politoed loses Pound (1)
        assert!(!is_move_allowed("politoed", 1, Regulation::MC));

        let mc_moves = get_pokemon_moves("politoed", Regulation::MC).expect("politoed moves");
        assert!(!mc_moves.contains(&1));
    }

    #[test]
    fn test_is_pokemon_allowed() {
        assert!(is_pokemon_allowed("archaludon", Regulation::MA));
        assert!(is_pokemon_allowed("archaludon", Regulation::MB));
        assert!(is_pokemon_allowed("archaludon", Regulation::MC));

        // Metagross (id: 376) is introduced in M-B
        assert!(!is_pokemon_allowed("metagross", Regulation::MA));
        assert!(is_pokemon_allowed("metagross", Regulation::MB));
        assert!(is_pokemon_allowed("metagross", Regulation::MC));

        // Baxcalibur (id: 998), Rillaboom (id: 812), Farfetch'd (id: 83), Salamence (id: 373) introduced in M-C
        assert!(!is_pokemon_allowed("baxcalibur", Regulation::MA));
        assert!(!is_pokemon_allowed("baxcalibur", Regulation::MB));
        assert!(is_pokemon_allowed("baxcalibur", Regulation::MC));

        assert!(!is_pokemon_allowed("rillaboom", Regulation::MA));
        assert!(!is_pokemon_allowed("rillaboom", Regulation::MB));
        assert!(is_pokemon_allowed("rillaboom", Regulation::MC));

        assert!(!is_pokemon_allowed("farfetchd", Regulation::MA));
        assert!(!is_pokemon_allowed("farfetchd", Regulation::MB));
        assert!(is_pokemon_allowed("farfetchd", Regulation::MC));

        assert!(!is_pokemon_allowed("salamence", Regulation::MA));
        assert!(!is_pokemon_allowed("salamence", Regulation::MB));
        assert!(is_pokemon_allowed("salamence", Regulation::MC));
    }

    #[test]
    fn test_regulation_mc_slash_move_additions() {
        // Slash: 163
        // Charizard should NOT have Slash in M-A or M-B, but should have it in M-C
        assert!(!is_move_allowed("charizard", 163, Regulation::MA));
        assert!(!is_move_allowed("charizard", 163, Regulation::MB));
        assert!(is_move_allowed("charizard", 163, Regulation::MC));

        // Mega forms should also have Slash in M-C
        assert!(is_move_allowed("charizardmegax", 163, Regulation::MC));
        assert!(is_move_allowed("charizardmegay", 163, Regulation::MC));

        // Archaludon should have Slash in M-C along with its removals
        assert!(!is_move_allowed("archaludon", 163, Regulation::MA));
        assert!(!is_move_allowed("archaludon", 163, Regulation::MB));
        assert!(is_move_allowed("archaludon", 163, Regulation::MC));

        // Garchomp, Weavile, Kingambit should have Slash in M-C
        assert!(is_move_allowed("garchomp", 163, Regulation::MC));
        assert!(is_move_allowed("garchompmega", 163, Regulation::MC));
        assert!(is_move_allowed("garchompmegaz", 163, Regulation::MC));
        assert!(is_move_allowed("weavile", 163, Regulation::MC));
        assert!(is_move_allowed("kingambit", 163, Regulation::MC));
    }

    #[test]
    fn test_regulation_md_patches_and_moves() {
        // M-C patches remain cumulatively applied in M-D
        assert!(!is_move_allowed("archaludon", 243, Regulation::MD));
        assert!(!is_move_allowed("archaludon", 368, Regulation::MD));
        assert!(is_move_allowed("archaludon", 163, Regulation::MD));
        assert!(!is_move_allowed("politoed", 1, Regulation::MD));

        // Psych Up (244)
        for slug in [
            "alakazam",
            "alakazammega",
            "starmie",
            "mrmime",
            "mawile",
            "mawilemega",
            "altaria",
            "castform",
            "absol",
            "absolmega",
            "absolmegaz",
            "roserade",
            "weavile",
            "rotom",
            "liepard",
            "musharna",
            "audino",
            "cofagrigus",
            "slurpuff",
            "drampa",
            "annihilape",
        ] {
            assert!(
                !is_move_allowed(slug, 244, Regulation::MC),
                "{slug} should not have Psych Up in M-C"
            );
            assert!(
                is_move_allowed(slug, 244, Regulation::MD),
                "{slug} should have Psych Up in M-D"
            );
        }
        for slug in [
            "rotomheat",
            "rotomwash",
            "rotomfrost",
            "rotomfan",
            "rotommow",
        ] {
            assert!(
                is_move_allowed(slug, 244, Regulation::MD),
                "{slug} should have Psych Up in M-D"
            );
        }

        // Slack Off (303)
        assert!(!is_move_allowed("emboar", 303, Regulation::MC));
        assert!(is_move_allowed("emboar", 303, Regulation::MD));
        assert!(is_move_allowed("emboarmega", 303, Regulation::MD));

        // Roost (355)
        assert!(!is_move_allowed("beedrill", 355, Regulation::MC));
        assert!(is_move_allowed("beedrill", 355, Regulation::MD));
        assert!(is_move_allowed("beedrillmega", 355, Regulation::MD));
        assert!(!is_move_allowed("hydreigon", 355, Regulation::MC));
        assert!(is_move_allowed("hydreigon", 355, Regulation::MD));

        // Tailwind (366)
        assert!(!is_move_allowed("emolga", 366, Regulation::MC));
        assert!(is_move_allowed("emolga", 366, Regulation::MD));

        // Wonder Room (472) & Play Rough (583)
        assert!(!is_move_allowed("umbreon", 472, Regulation::MC));
        assert!(is_move_allowed("umbreon", 472, Regulation::MD));
        for slug in [
            "vaporeon", "jolteon", "flareon", "espeon", "umbreon", "leafeon", "glaceon",
        ] {
            assert!(!is_move_allowed(slug, 583, Regulation::MC));
            assert!(is_move_allowed(slug, 583, Regulation::MD));
        }

        // Move stat adjustments
        let screech = crate::move_meta::get_move_meta("screech").unwrap();
        assert_eq!(*screech.accuracy(), Some(100));

        let rock_slide = crate::move_meta::get_move_meta("rockslide").unwrap();
        assert_eq!(*rock_slide.accuracy(), Some(95));
        assert_eq!(*rock_slide.secondary().as_ref().unwrap().chance(), 20);

        let steel_wing = crate::move_meta::get_move_meta("steelwing").unwrap();
        assert_eq!(*steel_wing.accuracy(), Some(100));

        let metal_sound = crate::move_meta::get_move_meta("metalsound").unwrap();
        assert_eq!(*metal_sound.accuracy(), Some(100));

        let frost_breath = crate::move_meta::get_move_meta("frostbreath").unwrap();
        assert_eq!(*frost_breath.accuracy(), Some(100));
    }
}
