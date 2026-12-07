//! dion-v8-engine: a proof of concept of a DION engine that embeds V8 directly.
//!
//! No N-API, no addon: this binary creates its own `v8::Isolate`, registers
//! `DION.parse` as a native global and runs a sample script that calls it. The
//! same engine that runs the JavaScript also builds the DION objects, with no
//! translation boundary in between. See this folder's README.md for the full
//! reasoning.

mod binding;
mod parser;

fn main() {
    let platform = v8::new_default_platform(0, false).make_shared();
    v8::V8::initialize_platform(platform);
    v8::V8::initialize();

    {
        let isolate = &mut v8::Isolate::new(v8::CreateParams::default());
        v8::scope!(let handle_scope, isolate);

        let context = v8::Context::new(handle_scope, Default::default());
        let scope = &v8::ContextScope::new(handle_scope, context);

        binding::install_dion_global(scope);

        let script_src = r#"
            const doc = DION.parse(`@Struct[user]
$name = Maria Silva
#age = 28
?active = 1`);
            JSON.stringify(doc);
        "#;

        let code = v8::String::new(scope, script_src).unwrap();
        let script = v8::Script::compile(scope, code, None).expect("failed to compile the script");
        let result = script.run(scope).expect("failed to run the script");
        let result = result.to_string(scope).unwrap();
        let result_str = result.to_rust_string_lossy(scope);

        println!("DION.parse result (native V8, no N-API): {}", result_str);

        // The expected result, spelled out: fails loudly if something regresses.
        assert_eq!(
            result_str,
            r#"{"name":"Maria Silva","age":28,"active":true}"#
        );
        println!("OK: V8 object built directly by the DION parser, no N-API.");
    }

    unsafe {
        v8::V8::dispose();
    }
    v8::V8::dispose_platform();
}
