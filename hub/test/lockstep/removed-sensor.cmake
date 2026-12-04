# Load with -DCMAKE_PROJECT_hsn_firmware_INCLUDE=<absolute path to this file>.
# Register the hub-owned test after firmware has defined its lockstep test support.
function(hsn_add_removal_lockstep)
  find_program(HSN_BUN REQUIRED NAMES bun)
  add_executable(hsn_removal_lockstep "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/removed-sensor.cpp")
  target_compile_features(hsn_removal_lockstep PRIVATE cxx_std_17)
  target_compile_options(hsn_removal_lockstep PRIVATE -fno-rtti)
  target_compile_definitions(hsn_removal_lockstep PRIVATE HSN_LOCKSTEP=1 HSN_BUN="${HSN_BUN}"
    HSN_HUB_MAIN="${CMAKE_CURRENT_FUNCTION_LIST_DIR}/removed-sensor-hub.ts")
  target_include_directories(hsn_removal_lockstep PRIVATE
    "${PROJECT_SOURCE_DIR}/tests/system_roles" "${PROJECT_SOURCE_DIR}/tests/lockstep")
  target_link_libraries(hsn_removal_lockstep PRIVATE hsn_test_support hsn_role_sensor hsn_role_siren
    hsn_role_gateway hsn_host)
  hsn_warnings(hsn_removal_lockstep)
  hsn_sanitizers(hsn_removal_lockstep)
  add_test(NAME hsn_removal_lockstep COMMAND hsn_removal_lockstep)
  set_tests_properties(hsn_removal_lockstep PROPERTIES LABELS lockstep)
endfunction()

cmake_language(DEFER CALL hsn_add_removal_lockstep)
