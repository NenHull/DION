//! Times the typed @Table parse without N-API: `cargo run --release --example bench_typed`
use std::time::Instant;

fn main() {
    let names = ["Maria Silva", "João Santos", "Ana Oliveira", "Pedro Costa", "Lucia Ferreira"];
    let cities = ["São Paulo", "Rio de Janeiro", "Belo Horizonte", "Salvador", "Curitiba"];
    let n = 100_000;
    let mut s = String::from("@Table[t] #id | $name | $city | #price | ?active | #qty\n");
    for i in 0..n {
        let price = (((i as f64).sin() * 100.0 + 200.0) * 100.0).round() / 100.0;
        s.push_str(&format!("{} | {} | {} | {} | {} | {}\n", i + 1, names[i % 5], cities[i % 5], price, (i % 3 != 0) as u8, i % 50));
    }
    let mb = s.len() as f64 / 1e6;
    let mut best = f64::MAX;
    for _ in 0..30 {
        let t = Instant::now();
        let table = dion_core::parse_table_typed(&s).unwrap().unwrap();
        std::hint::black_box(&table);
        best = best.min(t.elapsed().as_secs_f64() * 1e3);
    }
    println!("{} rows, {:.1} MB: best {:.2} ms ({:.0} MB/s)", n, mb, best, mb / (best / 1e3));
}
