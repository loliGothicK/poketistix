pub mod sim;
pub mod solver;
pub mod wasm_api;

#[cfg(test)]
mod tests {
    use damage_calc::calculate_input;
    use damage_calc::types::DamageInput;
    use damage_calc::types::Type;

    #[test]
    fn test_damage() {
        let input = DamageInput {
            level: 50,
            base_power: 100,
            bp_modifiers: vec![],
            attack: 158,
            attack_boost: -1,
            attack_modifiers: vec![],
            defense: 100,
            defense_boost: 0,
            defense_modifiers: vec![],
            is_physical: true,
            move_type: Type::Rock,
            defender_type1: Type::Fire,
            defender_type2: None,
            defender_type3: None,
            effectiveness_override: None,
            immune_override: None,
            spread_modifier: 4096,
            parental_bond_modifier: 4096,
            weather_modifier: 4096,
            is_crit: false,
            crit_modifier: 4096,
            stab_modifier: 6144, // 1.5x
            is_burned: false,
            final_modifiers: vec![],
            protect_modifier: 4096,
            tinted_lens: false,
            neuroforce: false,
            solid_rock: false,
        };

        let output = calculate_input(&input);
        assert_eq!(output.max, 144);
    }

    #[test]
    fn test_trick_room_memory_layout() {
        use crate::sim::battle::Battle;
        use std::mem::size_of;
        use std::num::NonZeroU8;

        // Verify niche optimization: Option<NonZeroU8> is exactly 1 byte
        assert_eq!(size_of::<Option<NonZeroU8>>(), 1);

        let mut battle = Battle::new();
        assert!(!battle.is_trick_room());
        assert_eq!(battle.trick_room_turns_left(), 0);
        assert_eq!(size_of_val(&battle.trick_room), 1);

        battle.trick_room = NonZeroU8::new(5);
        assert!(battle.is_trick_room());
        assert_eq!(battle.trick_room_turns_left(), 5);

        // Verify Side tailwind memory layout
        assert_eq!(size_of_val(&battle.p1.tailwind), 1);
        assert!(!battle.p1.is_tailwind());
        assert_eq!(battle.p1.tailwind_turns(), 0);
        battle.p1.tailwind = NonZeroU8::new(4);
        assert!(battle.p1.is_tailwind());
        assert_eq!(battle.p1.tailwind_turns(), 4);

        // Verify Battle.log holds BattleLog directly (96B instead of 120B)
        assert_eq!(size_of::<crate::sim::log::BattleLog>(), 96);
    }

    #[test]
    fn test_flash_fire_persists_after_mega_evolution() {
        use crate::sim::battle::Battle;
        use crate::sim::damage_evaluator::DamageEvaluator;
        use crate::wasm_api::{InputPokemonData, build_pokemon};
        use pkmn_meta::types::VolatileStatus;

        let make_battle = |activated: bool| {
            let mut battle = Battle::new();
            let mut houndoom = build_pokemon(&InputPokemonData {
                ident: "p1a".to_string(),
                species: "houndoom".to_string(),
                hp: 150,
                maxhp: 150,
                attack: 110,
                defense: 70,
                sp_attack: 130,
                sp_defense: 100,
                speed: 115,
                ability: Some("flashfire".to_string()),
                item: Some("houndoominite".to_string()),
                moves: vec!["flamethrower".to_string()],
                type1: "Dark".to_string(),
                type2: Some("Fire".to_string()),
                ..Default::default()
            });
            if activated {
                houndoom.volatile_status.push(VolatileStatus::Flashfire);
            }
            // Mega Evolve Houndoom into Mega Houndoom (ability changes to Solar Power)
            houndoom.mega_evolve("houndoommega", "solarpower");

            let snorlax = build_pokemon(&InputPokemonData {
                ident: "p2a".to_string(),
                species: "snorlax".to_string(),
                hp: 250,
                maxhp: 250,
                attack: 130,
                defense: 85,
                sp_attack: 85,
                sp_defense: 130,
                speed: 50,
                ability: Some("immunity".to_string()),
                moves: vec!["bodyslam".to_string()],
                type1: "Normal".to_string(),
                ..Default::default()
            });

            battle.p1.active.push(houndoom);
            battle.p2.active.push(snorlax);
            battle
        };

        let battle_base = make_battle(false);
        let battle_boosted = make_battle(true);

        assert_eq!(
            battle_boosted.p1.active[0]
                .ability
                .as_ref()
                .map(|a| a.as_str()),
            Some("solarpower")
        );
        assert!(
            battle_boosted.p1.active[0]
                .volatile_status
                .contains(&VolatileStatus::Flashfire)
        );

        let (base_min, base_max) =
            DamageEvaluator::new(&battle_base).evaluate_range("flamethrower", 1, 0, 2, 0, false);
        let (boosted_min, boosted_max) =
            DamageEvaluator::new(&battle_boosted).evaluate_range("flamethrower", 1, 0, 2, 0, false);

        assert!(base_max > 0);
        assert!(
            boosted_min > base_max,
            "Flash Fire boost should persist after Mega Evolution: base=({base_min}..={base_max}), boosted=({boosted_min}..={boosted_max})"
        );
    }

    #[test]
    fn test_stalwart_bypasses_substitute() {
        use crate::sim::action::MoveAction;
        use crate::sim::battle::Battle;
        use crate::wasm_api::{InputPokemonData, build_pokemon};
        use pkmn_meta::types::VolatileStatus;

        let mut battle = Battle::new();
        let archaludon = build_pokemon(&InputPokemonData {
            ident: "p1a".to_string(),
            species: "archaludon".to_string(),
            hp: 165,
            maxhp: 165,
            attack: 125,
            defense: 150,
            sp_attack: 145,
            sp_defense: 85,
            speed: 105,
            ability: Some("stalwart".to_string()),
            moves: vec!["flashcannon".to_string()],
            type1: "Steel".to_string(),
            type2: Some("Dragon".to_string()),
            ..Default::default()
        });
        let mut snorlax = build_pokemon(&InputPokemonData {
            ident: "p2a".to_string(),
            species: "snorlax".to_string(),
            hp: 200,
            maxhp: 250,
            attack: 130,
            defense: 85,
            sp_attack: 85,
            sp_defense: 130,
            speed: 50,
            ability: Some("thickfat".to_string()),
            moves: vec!["splash".to_string()],
            type1: "Normal".to_string(),
            substitute_hp: 62,
            ..Default::default()
        });
        snorlax.volatile_status.push(VolatileStatus::Substitute);

        battle.p1.active.push(archaludon);
        battle.p2.active.push(snorlax);

        let action = MoveAction {
            player: 1,
            slot: 0,
            move_id: "flashcannon".to_string(),
            original_move_id: "flashcannon".to_string(),
            target_player: 2,
            target_slot: 0,
            priority: 0,
            speed: 105,
            is_bounced: false,
            quick_draw: false,
        };

        battle
            .execute_move(&action)
            .expect("execute_move should succeed");

        let target = &battle.p2.active[0];
        assert!(
            target.hp.into_inner() < 200,
            "Stalwart should bypass Substitute and damage the target directly (hp={})",
            target.hp.into_inner()
        );
        assert!(
            target.volatile_status.contains(&VolatileStatus::Substitute),
            "Target's Substitute should remain intact when bypassed by Stalwart"
        );
        assert_eq!(
            target.substitute_hp, 62,
            "Target's Substitute HP should be untouched when bypassed by Stalwart"
        );
    }

    #[test]
    fn test_reg_md_items_assault_vest_weakness_policy_orbs_mirror_herb() {
        use crate::sim::action::MoveAction;
        use crate::sim::battle::{Battle, Stat};
        use crate::sim::damage_evaluator::DamageEvaluator;
        use crate::sim::end_of_turn_phase::EndOfTurnPhase;
        use crate::wasm_api::{InputPokemonData, build_pokemon};
        use pkmn_meta::types::Status;

        // 1. Assault Vest reduces special damage
        let make_av_battle = |item: Option<&str>| {
            let mut b = Battle::new();
            b.p1.active.push(build_pokemon(&InputPokemonData {
                ident: "p1a".to_string(),
                species: "latios".to_string(),
                hp: 155,
                maxhp: 155,
                sp_attack: 150,
                speed: 130,
                ability: Some("levitate".to_string()),
                moves: vec!["lusterpurge".to_string()],
                type1: "Dragon".to_string(),
                type2: Some("Psychic".to_string()),
                ..Default::default()
            }));
            b.p2.active.push(build_pokemon(&InputPokemonData {
                ident: "p2a".to_string(),
                species: "snorlax".to_string(),
                hp: 250,
                maxhp: 250,
                sp_defense: 130,
                speed: 50,
                ability: Some("thickfat".to_string()),
                item: item.map(String::from),
                moves: vec!["bodyslam".to_string()],
                type1: "Normal".to_string(),
                ..Default::default()
            }));
            b
        };
        let (_, no_av_max) = DamageEvaluator::new(&make_av_battle(None)).evaluate_range(
            "lusterpurge",
            1,
            0,
            2,
            0,
            false,
        );
        let (_, av_max) = DamageEvaluator::new(&make_av_battle(Some("assault-vest")))
            .evaluate_range("lusterpurge", 1, 0, 2, 0, false);
        assert!(
            av_max < no_av_max,
            "Assault Vest should reduce special damage: av={av_max}, base={no_av_max}"
        );

        // 2. Weakness Policy triggers +2 Atk/SpA on super-effective hit & consumes item
        let mut wp_battle = Battle::new();
        wp_battle.p1.active.push(build_pokemon(&InputPokemonData {
            ident: "p1a".to_string(),
            species: "cobalion".to_string(),
            hp: 166,
            maxhp: 166,
            attack: 110,
            sp_attack: 110,
            speed: 128,
            ability: Some("justified".to_string()),
            moves: vec!["sacredsword".to_string()],
            type1: "Steel".to_string(),
            type2: Some("Fighting".to_string()),
            ..Default::default()
        }));
        wp_battle.p2.active.push(build_pokemon(&InputPokemonData {
            ident: "p2a".to_string(),
            species: "regirock".to_string(),
            hp: 200,
            maxhp: 200,
            defense: 220,
            sp_defense: 120,
            speed: 70,
            ability: Some("clearbody".to_string()),
            item: Some("weakness-policy".to_string()),
            moves: vec!["rockslide".to_string()],
            type1: "Rock".to_string(),
            ..Default::default()
        }));
        wp_battle
            .execute_move(&MoveAction {
                player: 1,
                slot: 0,
                move_id: "sacredsword".to_string(),
                original_move_id: "sacredsword".to_string(),
                target_player: 2,
                target_slot: 0,
                priority: 0,
                speed: 128,
                is_bounced: false,
                quick_draw: false,
            })
            .expect("sacredsword should succeed");
        assert_eq!(wp_battle.p2.active[0].item, None);
        assert_eq!(wp_battle.p2.active[0].boosts.atk.into_inner(), 2);
        assert_eq!(wp_battle.p2.active[0].boosts.spa.into_inner(), 2);

        // 3. Toxic Orb & Flame Orb trigger at end of turn
        let mut orb_battle = Battle::new();
        orb_battle.p1.active.push(build_pokemon(&InputPokemonData {
            ident: "p1a".to_string(),
            species: "zangoose".to_string(),
            hp: 148,
            maxhp: 148,
            speed: 110,
            ability: Some("toxicboost".to_string()),
            item: Some("toxic-orb".to_string()),
            moves: vec!["facade".to_string()],
            type1: "Normal".to_string(),
            ..Default::default()
        }));
        orb_battle.p2.active.push(build_pokemon(&InputPokemonData {
            ident: "p2a".to_string(),
            species: "snorlax".to_string(),
            hp: 250,
            maxhp: 250,
            speed: 50,
            ability: Some("thickfat".to_string()),
            item: Some("flame-orb".to_string()),
            moves: vec!["facade".to_string()],
            type1: "Normal".to_string(),
            ..Default::default()
        }));
        EndOfTurnPhase::execute(&mut orb_battle);
        assert_eq!(orb_battle.p1.active[0].status, Some(Status::Toxic));
        assert_eq!(orb_battle.p2.active[0].status, Some(Status::Burn));

        // 4. Mirror Herb & Adrenaline Orb
        let mut herb_battle = Battle::new();
        herb_battle.p1.active.push(build_pokemon(&InputPokemonData {
            ident: "p1a".to_string(),
            species: "terrakion".to_string(),
            hp: 166,
            maxhp: 166,
            speed: 128,
            ability: Some("justified".to_string()),
            item: Some("adrenaline-orb".to_string()),
            moves: vec!["rockslide".to_string()],
            type1: "Rock".to_string(),
            type2: Some("Fighting".to_string()),
            ..Default::default()
        }));
        herb_battle.p2.active.push(build_pokemon(&InputPokemonData {
            ident: "p2a".to_string(),
            species: "flamigo".to_string(),
            hp: 157,
            maxhp: 157,
            speed: 110,
            ability: Some("scrappy".to_string()),
            item: Some("mirror-herb".to_string()),
            moves: vec!["closecombat".to_string()],
            type1: "Flying".to_string(),
            type2: Some("Fighting".to_string()),
            ..Default::default()
        }));
        // Intimidate triggers Adrenaline Orb -> Terrakion gets +1 Spe -> Flamigo's Mirror Herb copies +1 Spe
        herb_battle.apply_stat_change(1, 0, vec![(Stat::Atk, -1)], 2, Some("intimidate"));
        assert_eq!(herb_battle.p1.active[0].item, None);
        assert_eq!(herb_battle.p1.active[0].boosts.spe.into_inner(), 1);
        assert_eq!(herb_battle.p2.active[0].item, None);
        assert_eq!(herb_battle.p2.active[0].boosts.spe.into_inner(), 1);
    }

    #[test]
    fn test_reg_md_abilities_commander_order_up_special_order_battle_bond() {
        use crate::sim::action::MoveAction;
        use crate::sim::battle::Battle;
        use crate::sim::sections::switch::trigger_switch_in_ability;
        use crate::wasm_api::{InputPokemonData, build_pokemon};

        // 1. Commander merge + Order Up + Champions single-target spread move on merged Dondozo
        let mut battle = Battle::new();
        battle.p1.active.push(build_pokemon(&InputPokemonData {
            ident: "p1a".to_string(),
            species: "dondozo".to_string(),
            hp: 225,
            maxhp: 225,
            attack: 120,
            defense: 135,
            sp_attack: 85,
            sp_defense: 85,
            speed: 55,
            ability: Some("unaware".to_string()),
            moves: vec!["orderup".to_string()],
            type1: "Water".to_string(),
            ..Default::default()
        }));
        battle.p1.active.push(build_pokemon(&InputPokemonData {
            ident: "p1b".to_string(),
            species: "tatsugiri-curly".to_string(),
            hp: 143,
            maxhp: 143,
            sp_attack: 140,
            speed: 102,
            ability: Some("commander".to_string()),
            moves: vec!["dracometeor".to_string()],
            type1: "Dragon".to_string(),
            type2: Some("Water".to_string()),
            ..Default::default()
        }));
        battle.p2.active.push(build_pokemon(&InputPokemonData {
            ident: "p2a".to_string(),
            species: "charizard".to_string(),
            hp: 153,
            maxhp: 153,
            defense: 98,
            sp_attack: 129,
            sp_defense: 105,
            speed: 120,
            ability: Some("blaze".to_string()),
            moves: vec!["heatwave".to_string()],
            type1: "Fire".to_string(),
            type2: Some("Flying".to_string()),
            ..Default::default()
        }));

        trigger_switch_in_ability(&mut battle, 1, 1);
        assert!(battle.p1.active[1].is_commanded);
        assert_eq!(
            battle.p1.active[0].commander_form.as_deref(),
            Some("tatsugiricurly")
        );
        assert_eq!(battle.p1.active[0].boosts.atk.into_inner(), 2);
        assert_eq!(battle.p1.active[0].boosts.def.into_inner(), 2);
        assert_eq!(battle.p1.active[0].boosts.spe.into_inner(), 2);

        // Order Up raises Atk by +1 (to +3) for Curly Tatsugiri
        battle
            .execute_move(&MoveAction {
                player: 1,
                slot: 0,
                move_id: "orderup".to_string(),
                original_move_id: "orderup".to_string(),
                target_player: 2,
                target_slot: 0,
                priority: 0,
                speed: 110,
                is_bounced: false,
                quick_draw: false,
            })
            .expect("orderup should succeed");
        assert_eq!(battle.p1.active[0].boosts.atk.into_inner(), 3);

        // 2. Special Order (+1 SpA on switch-in / Mega)
        let mut so_battle = Battle::new();
        so_battle.p1.active.push(build_pokemon(&InputPokemonData {
            ident: "p1a".to_string(),
            species: "tatsugiri-mega".to_string(),
            hp: 143,
            maxhp: 143,
            sp_attack: 155,
            speed: 112,
            ability: Some("specialorder".to_string()),
            moves: vec!["dracometeor".to_string()],
            type1: "Dragon".to_string(),
            type2: Some("Water".to_string()),
            ..Default::default()
        }));
        trigger_switch_in_ability(&mut so_battle, 1, 0);
        assert_eq!(so_battle.p1.active[0].boosts.spa.into_inner(), 1);

        // 3. Battle Bond (+1 Atk/SpA/Spe once on KO)
        let mut bb_battle = Battle::new();
        bb_battle.p1.active.push(build_pokemon(&InputPokemonData {
            ident: "p1a".to_string(),
            species: "greninja-battle-bond".to_string(),
            hp: 147,
            maxhp: 147,
            sp_attack: 155,
            speed: 142,
            ability: Some("battlebond".to_string()),
            moves: vec!["surf".to_string()],
            type1: "Water".to_string(),
            type2: Some("Dark".to_string()),
            ..Default::default()
        }));
        bb_battle.p2.active.push(build_pokemon(&InputPokemonData {
            ident: "p2a".to_string(),
            species: "heatran".to_string(),
            hp: 1,
            maxhp: 166,
            sp_defense: 126,
            speed: 97,
            ability: Some("flashfire".to_string()),
            moves: vec!["heatwave".to_string()],
            type1: "Fire".to_string(),
            type2: Some("Steel".to_string()),
            ..Default::default()
        }));
        bb_battle
            .execute_move(&MoveAction {
                player: 1,
                slot: 0,
                move_id: "surf".to_string(),
                original_move_id: "surf".to_string(),
                target_player: 2,
                target_slot: 0,
                priority: 0,
                speed: 142,
                is_bounced: false,
                quick_draw: false,
            })
            .expect("surf should succeed");
        assert!(bb_battle.p1.active[0].battle_bond_used);
        assert_eq!(bb_battle.p1.active[0].boosts.atk.into_inner(), 1);
        assert_eq!(bb_battle.p1.active[0].boosts.spa.into_inner(), 1);
        assert_eq!(bb_battle.p1.active[0].boosts.spe.into_inner(), 1);
    }
}
